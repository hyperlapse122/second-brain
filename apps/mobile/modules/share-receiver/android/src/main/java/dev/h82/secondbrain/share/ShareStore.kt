package dev.h82.secondbrain.share

import android.content.ContentResolver
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

enum class ShareProblem { TOO_LARGE, UNSUPPORTED, TOO_MANY, UNREADABLE }

class ShareException(val problem: ShareProblem) : Exception()

/** The queue the app imports, `filesDir/share-queue/<key>/item.json` beside the shared file as `file` (`src/core/share-queue.ts`). */
class ShareStore(private val context: Context, share: String) {
  private val queue = File(context.filesDir, "share-queue")
  /** Items are built in here. The importer skips it, and reports it once it is old: the share was cut off. */
  private val work = File(queue, ".tmp-$share")

  fun begin() {
    work.mkdirs()
  }

  fun end() {
    work.deleteRecursively()
  }

  /** The server signed in to, or null signed out, and the workspace chosen there for shares. */
  class Config(val origin: String?, val workspace: String?)

  /** Written by the app (`src/data/share-config.android.ts`). Nothing in it is secret. */
  fun config(): Config =
    try {
      val json = JSONObject(File(context.filesDir, "share-config.json").readText())
      fun text(name: String) = if (json.isNull(name)) null else json.optString(name).ifEmpty { null }
      Config(text("origin"), text("workspace"))
    } catch (error: Exception) {
      Config(null, null)
    }

  fun saveText(key: String, content: String, title: String?, url: String?, config: Config) {
    write(key, config) { record, _ ->
      record.put("content", content)
      title?.let { record.put("title", it) }
      url?.let { record.put("url", it) }
    }
  }

  /** Leaves word for the app of what could not be saved while nobody was looking (`src/core/share-import.ts`). */
  fun saveProblem(key: String, message: String) {
    try {
      commit(key) { _ -> JSONObject().put("problem", message) }
    } catch (error: Exception) {
      // Nothing can be written at all.
    }
  }

  fun saveFile(key: String, uri: Uri, intentType: String?, content: String?, config: Config) {
    // Only what another app serves. A file path, or our own provider, would let a caller have us send our own data.
    // Android also takes `user@authority`, which names the same provider.
    val authority = uri.authority.orEmpty().substringAfterLast('@')
    if (uri.scheme != ContentResolver.SCHEME_CONTENT || authority.startsWith(context.packageName)) throw ShareException(ShareProblem.UNREADABLE)
    val type = context.contentResolver.getType(uri) ?: intentType?.takeUnless { '*' in it } ?: "application/octet-stream"
    val shown = displayName(uri)
    val picture = type.startsWith("image/") && type != "image/gif" && type != "image/svg+xml"
    val name = if (picture) "${baseName(shown)}.jpg" else routableName(shown, type)
    write(key, config) { record, target ->
      if (picture) writeJpeg(uri, target) else copy(uri, target)
      if (target.length() > MAX_FILE_BYTES) throw ShareException(ShareProblem.TOO_LARGE)
      content?.let { record.put("content", it) }
      record.put("file", JSONObject().put("name", name).put("mimeType", if (picture) "image/jpeg" else type).put("size", target.length()))
    }
  }

  private fun write(key: String, config: Config, fill: (JSONObject, File) -> Unit) =
    commit(key) { building ->
      val record = JSONObject().put("v", 1).put("key", key).put("at", now()).put("source", "android-share")
      config.origin?.let { record.put("origin", it) }
      config.workspace?.let { record.put("workspace", it) }
      fill(record, File(building, "file"))
      record
    }

  /** Built in the work folder and renamed into place, so an item is there whole or not at all. */
  private fun commit(key: String, build: (File) -> JSONObject) {
    val done = File(queue, key)
    // Saved by an earlier run that was cut off later on.
    if (done.exists()) return
    val building = File(work, key)
    building.deleteRecursively()
    try {
      if (!building.mkdirs()) throw IOException("Cannot create the queue")
      val record = build(building)
      FileOutputStream(File(building, "item.json")).use {
        it.write(record.toString().toByteArray())
        it.fd.sync()
      }
      if (!building.renameTo(done)) throw IOException("Cannot finish the item")
    } finally {
      building.deleteRecursively()
    }
  }

  private fun now(): String =
    SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date())

  private fun displayName(uri: Uri): String {
    val name =
      context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) cursor.getString(0) else null
      }
    val clean = (name ?: uri.lastPathSegment ?: "file").replace(Regex("[/\\\\\\p{Cntrl}]"), "_").trimStart('.')
    return clean.takeLast(80).ifEmpty { "file" }
  }

  private fun baseName(name: String) = name.substringBeforeLast('.').ifEmpty { "image" }

  /** The server reads a PDF or an Office file by its extension, and a shared name may have none. */
  private fun routableName(name: String, type: String): String {
    if (name.substringAfterLast('.', "").lowercase() in READABLE) return name
    val extension = MimeTypeMap.getSingleton().getExtensionFromMimeType(type.lowercase())
    if (extension != null && extension in READABLE) return "$name.$extension"
    if (type.startsWith("text/")) return "$name.txt"
    throw ShareException(ShareProblem.UNSUPPORTED)
  }

  private fun copy(uri: Uri, target: File) {
    val input = context.contentResolver.openInputStream(uri) ?: throw ShareException(ShareProblem.UNREADABLE)
    input.use { source ->
      FileOutputStream(target).use { output ->
        val buffer = ByteArray(64 * 1024)
        var total = 0L
        while (true) {
          val read = source.read(buffer)
          if (read < 0) break
          total += read
          if (total > MAX_FILE_BYTES) throw ShareException(ShareProblem.TOO_LARGE)
          output.write(buffer, 0, read)
        }
        output.fd.sync()
      }
    }
  }

  /** HEIC is not readable by the server, and a photo is far larger than its text needs: a JPEG of at most 2048 a side. */
  private fun writeJpeg(uri: Uri, target: File) {
    val decoded = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) decode(uri) else decodeLegacy(uri)
    // JPEG has no transparency: what was transparent turns white, not black.
    val flat = Bitmap.createBitmap(decoded.width, decoded.height, Bitmap.Config.ARGB_8888)
    Canvas(flat).apply {
      drawColor(Color.WHITE)
      drawBitmap(decoded, 0f, 0f, null)
    }
    decoded.recycle()
    FileOutputStream(target).use {
      if (!flat.compress(Bitmap.CompressFormat.JPEG, 85, it)) throw ShareException(ShareProblem.UNREADABLE)
      it.fd.sync()
    }
    flat.recycle()
  }

  @androidx.annotation.RequiresApi(Build.VERSION_CODES.P)
  private fun decode(uri: Uri): Bitmap =
    ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.contentResolver, uri)) { decoder, info, _ ->
      decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
      val longest = maxOf(info.size.width, info.size.height)
      if (longest > MAX_EDGE) {
        val scale = MAX_EDGE.toFloat() / longest
        decoder.setTargetSize(maxOf((info.size.width * scale).toInt(), 1), maxOf((info.size.height * scale).toInt(), 1))
      }
    }

  private fun decodeLegacy(uri: Uri): Bitmap {
    fun <T> open(use: (java.io.InputStream) -> T): T =
      (context.contentResolver.openInputStream(uri) ?: throw ShareException(ShareProblem.UNREADABLE)).use(use)

    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    open { BitmapFactory.decodeStream(it, null, bounds) }
    var sample = 1
    while (maxOf(bounds.outWidth, bounds.outHeight) / sample > MAX_EDGE) sample *= 2
    val bitmap = open { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) }
      ?: throw ShareException(ShareProblem.UNREADABLE)
    val degrees =
      when (open { ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL) }) {
        ExifInterface.ORIENTATION_ROTATE_90 -> 90f
        ExifInterface.ORIENTATION_ROTATE_180 -> 180f
        ExifInterface.ORIENTATION_ROTATE_270 -> 270f
        else -> 0f
      }
    if (degrees == 0f) return bitmap
    return Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, Matrix().apply { postRotate(degrees) }, true)
  }

  private companion object {
    /** `MAX_CAPTURE_FILE_BYTES` in `packages/brain-api`. */
    const val MAX_FILE_BYTES = 10_000_000L
    const val MAX_EDGE = 2048

    /** Extensions the server can read, as `routeAttachment` in apps/web decides them. */
    val READABLE =
      setOf(
        "pdf", "jpg", "jpeg", "png", "webp", "svg", "gif", "bmp", "html", "htm", "xml", "xlsx", "xlsm", "xlsb", "xls", "et", "docx", "ods",
        "odt", "csv", "numbers", "txt", "text", "md", "markdown", "log", "json", "ics", "yaml", "yml", "tsv",
      )
  }
}
