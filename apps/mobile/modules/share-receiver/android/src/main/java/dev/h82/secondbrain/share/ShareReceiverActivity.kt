package dev.h82.secondbrain.share

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Patterns
import android.view.ContextThemeWrapper
import android.widget.Toast
import kotlin.concurrent.thread

/** Saves what was shared and returns to the app it came from. There is nothing to fill in. */
class ShareReceiverActivity : Activity() {
  private class Outcome(val saved: Int, val problems: Set<ShareProblem>, val signedIn: Boolean)

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // Recreated after the process died: the items of the first run are on disk, and the grant to read is gone.
    if (savedInstanceState != null || (intent.action != Intent.ACTION_SEND && intent.action != Intent.ACTION_SEND_MULTIPLE)) {
      finish()
      return
    }
    // The activity stays while the copy runs: its permission to read the shared files ends with it.
    thread(name = "share-save") {
      val outcome = save(intent)
      runOnUiThread { report(outcome) }
    }
  }

  private fun save(intent: Intent): Outcome {
    val store = ShareStore(applicationContext)
    val config = store.config()
    val problems = mutableSetOf<ShareProblem>()
    var saved = 0

    val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim().orEmpty()
    val subject = (intent.getStringExtra(Intent.EXTRA_SUBJECT) ?: intent.getStringExtra(Intent.EXTRA_TITLE))?.trim().orEmpty()
    val url = Patterns.WEB_URL.matcher(text).let { if (it.find()) it.group() else null }?.takeIf { it.startsWith("http://") || it.startsWith("https://") }
    // A browser sends the page's title as the subject and its address as the text.
    val title = subject.takeIf { url != null && it.isNotEmpty() && '\n' !in it && it != url }
    val content = listOfNotNull(title?.takeIf { it !in text }, text.takeIf { it.isNotEmpty() }).joinToString("\n\n")

    val streams = streams(intent)
    if (streams.size > MAX_ITEMS) problems += ShareProblem.TOO_MANY
    if (streams.isEmpty()) {
      if (content.isNotEmpty()) {
        try {
          store.saveText(content, title, url, config.workspace)
          saved = 1
        } catch (error: Exception) {
          problems += ShareProblem.UNREADABLE
        }
      }
    } else {
      streams.take(MAX_ITEMS).forEachIndexed { index, uri ->
        try {
          store.saveFile(uri, intent.type, content.takeIf { index == 0 && it.isNotEmpty() }, config.workspace)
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
    return Outcome(saved, problems, config.signedIn)
  }

  private fun streams(intent: Intent): List<Uri> {
    @Suppress("DEPRECATION")
    val extras: List<Uri?> =
      if (intent.action == Intent.ACTION_SEND_MULTIPLE) intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty()
      else listOf(intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))
    return extras.filterNotNull()
  }

  private fun report(outcome: Outcome) {
    val lines = mutableListOf<String>()
    if (outcome.saved > 0) {
      val count = if (outcome.saved > 1) "${outcome.saved}개를 " else ""
      lines += if (outcome.signedIn) "인박스에 ${count}저장했어요" else "${count}저장했어요. 앱에서 로그인하면 보내요"
      // The item is on disk. Sending it is the app's work, started here without showing the app.
      startService(Intent(this, ShareDrainService::class.java))
    }
    if (ShareProblem.TOO_LARGE in outcome.problems) lines += "10MB보다 큰 파일은 저장하지 못했어요"
    if (ShareProblem.UNSUPPORTED in outcome.problems) lines += "읽을 수 없는 형식은 저장하지 못했어요"
    if (ShareProblem.TOO_MANY in outcome.problems) lines += "한 번에 ${MAX_ITEMS}개까지만 저장해요"
    if (ShareProblem.UNREADABLE in outcome.problems) lines += "일부를 읽거나 저장하지 못했어요"
    if (lines.isEmpty()) lines += "저장할 수 있는 내용이 없어요"
    val message = lines.joinToString("\n")

    if (outcome.saved > 0 && outcome.problems.isEmpty()) {
      Toast.makeText(applicationContext, message, Toast.LENGTH_SHORT).show()
      finish()
      return
    }
    // A failure stays until it is read.
    val theme = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) android.R.style.Theme_DeviceDefault_DayNight else android.R.style.Theme_DeviceDefault
    AlertDialog.Builder(ContextThemeWrapper(this, theme))
      .setTitle("Second Brain")
      .setMessage(message)
      .setPositiveButton("닫기") { _, _ -> finish() }
      .setOnCancelListener { finish() }
      .show()
  }

  private companion object {
    const val MAX_ITEMS = 10
  }
}
