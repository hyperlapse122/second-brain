package dev.h82.secondbrain.share

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.ContextThemeWrapper
import android.widget.ProgressBar
import android.widget.Toast

/** Shows how saving what was shared goes, then returns to the app it came from. There is nothing to fill in. */
class ShareReceiverActivity : Activity() {
  private val main = Handler(Looper.getMainLooper())
  private var dialog: AlertDialog? = null
  /** Null once the save has ended. */
  private var stopWatching: (() -> Unit)? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // Recreated: the service has what was shared since the first time.
    if (savedInstanceState != null || (intent.action != Intent.ACTION_SEND && intent.action != Intent.ACTION_SEND_MULTIPLE)) {
      finish()
      return
    }
    stopWatching = ShareSaveService.start(this, intent, ::report)
    main.postDelayed(::showProgress, PROGRESS_AFTER_MS)
  }

  override fun onPause() {
    super.onPause()
    // The owner is going elsewhere, where a result shown here is not seen. The service reports it instead.
    if (stopWatching != null) finish()
  }

  override fun finish() {
    stopWatch()
    super.finish()
  }

  override fun onDestroy() {
    main.removeCallbacksAndMessages(null)
    stopWatch()
    dialog?.dismiss()
    super.onDestroy()
  }

  /** From here on the service reports by itself: a dialog on a closing screen would not be read. */
  private fun stopWatch() {
    stopWatching?.invoke()
    stopWatching = null
  }

  private fun showProgress() {
    val padding = (24 * resources.displayMetrics.density).toInt()
    val context = themed()
    dialog =
      AlertDialog.Builder(context)
        .setTitle("저장하는 중이에요")
        .setMessage("닫아도 계속 저장해요.")
        .setView(ProgressBar(context).apply { setPadding(padding, 0, padding, padding) })
        .setNegativeButton("닫기") { _, _ -> finish() }
        .setOnCancelListener { finish() }
        .show()
  }

  private fun report(outcome: ShareOutcome) {
    stopWatching = null
    main.removeCallbacksAndMessages(null)
    dialog?.dismiss()
    if (outcome.complete) {
      Toast.makeText(applicationContext, outcome.message, Toast.LENGTH_SHORT).show()
      finish()
      return
    }
    // A failure stays until it is read.
    dialog =
      AlertDialog.Builder(themed())
        .setTitle("Second Brain")
        .setMessage(outcome.message)
        .setPositiveButton("닫기") { _, _ -> finish() }
        .setOnCancelListener { finish() }
        .show()
  }

  private fun themed(): Context =
    ContextThemeWrapper(this, if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) android.R.style.Theme_DeviceDefault_DayNight else android.R.style.Theme_DeviceDefault)

  private companion object {
    const val PROGRESS_AFTER_MS = 600L
  }
}
