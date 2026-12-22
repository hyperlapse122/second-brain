package dev.h82.secondbrain.share

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Process
import android.util.Patterns
import android.widget.Toast
import java.util.UUID
import kotlin.concurrent.thread

class ShareOutcome(private val saved: Int, private val problems: Set<ShareProblem>, private val signedIn: Boolean) {
  val anySaved = saved > 0
  val complete = anySaved && problems.isEmpty()

  val message: String
    get() {
      val lines = mutableListOf<String>()
      if (anySaved) {
        val count = if (saved > 1) "${saved}개를 " else ""
        lines += if (signedIn) "인박스에 ${count}저장했어요" else "${count}저장했어요. 앱에서 로그인하면 보내요"
      }
      if (ShareProblem.TOO_LARGE in problems) lines += "10MB보다 큰 파일은 저장하지 못했어요"
      if (ShareProblem.UNSUPPORTED in problems) lines += "읽을 수 없는 형식은 저장하지 못했어요"
      if (ShareProblem.TOO_MANY in problems) lines += "한 번에 ${ShareSaveService.MAX_ITEMS}개까지만 저장해요"
      if (ShareProblem.UNREADABLE in problems) lines += "일부를 읽거나 저장하지 못했어요"
      if (lines.isEmpty()) lines += "저장할 수 있는 내용이 없어요"
      return lines.joinToString("\n")
    }
}

/**
 * Copies what was shared into the queue. The permission to read the shared files is handed on to this service, so the
 * copy survives the owner leaving the share screen. It runs in the foreground, because Android freezes an app that has
 * shown a screen ten seconds after that screen is gone. Everything but the copy itself runs on the main thread.
 */
class ShareSaveService : Service() {
  private val main = Handler(Looper.getMainLooper())
  private var running = 0
  private var lastStartId = 0

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent, flags: Int, startId: Int): Int {
    running += 1
    lastStartId = startId
    goForeground()
    val share = intent.getStringExtra(SHARE).orEmpty()
    val store = ShareStore(applicationContext, share)
    store.begin()
    thread(name = "share-save") {
      val outcome = save(intent, share, store)
      main.post { finished(share, store, outcome) }
    }
    // Keeps the start, and with it the permission, until stopSelf. A killed process gets the same share again, except
    // from Android 14 on, where a short service is not started again: the app then tells of what `begin` left behind.
    return START_REDELIVER_INTENT
  }

  /** About three minutes after the start. If the copy does not finish after all, the app says so (`share-import.ts`). */
  override fun onTimeout(startId: Int) = stopSelf()

  private fun goForeground() {
    val builder =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        getSystemService(NotificationManager::class.java)
          .createNotificationChannel(NotificationChannel(CHANNEL, "공유한 내용 저장", NotificationManager.IMPORTANCE_LOW))
        Notification.Builder(this, CHANNEL)
      } else {
        @Suppress("DEPRECATION") Notification.Builder(this)
      }
    // Required, but shown only with the permission for notifications, which this app does not ask for.
    val notification = builder.setSmallIcon(android.R.drawable.stat_sys_download).setContentTitle("공유한 내용을 저장하는 중이에요").build()
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SHORT_SERVICE)
      else startForeground(1, notification)
    } catch (error: IllegalStateException) {
      // Not allowed when the share screen is gone already. The copy goes on for as long as Android lets it.
    }
  }

  private fun finished(share: String, store: ShareStore, outcome: ShareOutcome) {
    // The items are on disk. Sending them is the app's work, started here without showing the app.
    if (outcome.anySaved) {
      try {
        startService(Intent(this, ShareDrainService::class.java))
      } catch (error: IllegalStateException) {
        // Too long in the background to start it. The app sends them when it opens.
      }
    }
    val watcher = watchers.remove(share)
    if (watcher != null) {
      watcher(outcome)
    } else {
      // Android may not show this from the background, so what failed also waits in the app.
      Toast.makeText(applicationContext, outcome.message, Toast.LENGTH_SHORT).show()
      if (!outcome.complete) store.saveProblem(key(share, "problem"), outcome.message)
    }
    store.end()
    running -= 1
    // Stopping ends the permission of every share that came before, so only once none is being copied.
    if (running == 0) stopSelf(lastStartId)
  }

  private fun save(intent: Intent, share: String, store: ShareStore): ShareOutcome {
    val config = store.config()
    val problems = mutableSetOf<ShareProblem>()
    var saved = 0

    val text = intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty()
    val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT).orEmpty()
    val url = Patterns.WEB_URL.matcher(text).let { if (it.find()) it.group() else null }?.takeIf { it.startsWith("http://") || it.startsWith("https://") }
    // A browser sends the page's title as the subject and its address as the text.
    val title = subject.takeIf { url != null && it.isNotEmpty() && '\n' !in it && it != url }
    val content = listOfNotNull(title?.takeIf { it !in text }, text.takeIf { it.isNotEmpty() }).joinToString("\n\n")

    @Suppress("DEPRECATION")
    val streams = intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty()
    if (streams.size > MAX_ITEMS) problems += ShareProblem.TOO_MANY
    if (streams.isEmpty()) {
      if (content.isNotEmpty()) {
        try {
          store.saveText(key(share, "text"), content, title, url, config)
          saved = 1
        } catch (error: Exception) {
          problems += ShareProblem.UNREADABLE
        }
      }
    } else {
      streams.take(MAX_ITEMS).forEachIndexed { index, uri ->
        try {
          store.saveFile(key(share, "$index"), uri, intent.type, content.takeIf { index == 0 && it.isNotEmpty() }, config)
          saved += 1
        } catch (error: ShareException) {
          problems += error.problem
        } catch (error: Exception) {
          problems += ShareProblem.UNREADABLE
        } catch (error: OutOfMemoryError) {
          problems += ShareProblem.TOO_LARGE
        }
      }
    }
    return ShareOutcome(saved, problems, config.origin != null)
  }

  companion object {
    const val MAX_ITEMS = 10
    private const val SHARE = "share"
    private const val CHANNEL = "share-save"

    /** Who shows how a share ended. Main thread only. */
    private val watchers = mutableMapOf<String, (ShareOutcome) -> Unit>()

    /** The same for a share that is delivered again, so it is saved once. */
    private fun key(share: String, part: String) = UUID.nameUUIDFromBytes("$share/$part".toByteArray()).toString()

    /** Starts saving what `sent` holds. Returns how to stop watching, after which the service reports by itself. */
    fun start(context: Context, sent: Intent, watcher: (ShareOutcome) -> Unit): () -> Unit {
      val share = UUID.randomUUID().toString()
      val streams = streams(sent)
      val intent =
        Intent(context, ShareSaveService::class.java)
          .setType(sent.type)
          .putExtra(SHARE, share)
          .putExtra(Intent.EXTRA_TEXT, sent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim())
          .putExtra(Intent.EXTRA_SUBJECT, (sent.getStringExtra(Intent.EXTRA_SUBJECT) ?: sent.getStringExtra(Intent.EXTRA_TITLE))?.trim())
          .putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(streams))
      // Only a permission this app holds can be handed on; naming another address here would refuse the whole start.
      val granted =
        streams.filter {
          context.checkUriPermission(it, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION) == PackageManager.PERMISSION_GRANTED
        }
      if (granted.isNotEmpty()) {
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        intent.clipData = ClipData.newRawUri(null, granted.first()).apply { granted.drop(1).forEach { addItem(ClipData.Item(it)) } }
      }
      watchers[share] = watcher
      context.startService(intent)
      return { watchers.remove(share) }
    }

    @Suppress("DEPRECATION")
    private fun streams(intent: Intent): List<Uri> {
      val extras: List<Uri?> =
        if (intent.action == Intent.ACTION_SEND_MULTIPLE) intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty()
        else listOf(intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))
      return extras.filterNotNull()
    }
  }
}
