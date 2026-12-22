package dev.h82.secondbrain.share

import android.content.Intent
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

/** Runs the `BrainShareDrain` task of `src/background.ts`, which imports the queue and sends it. */
class ShareDrainService : HeadlessJsTaskService() {
  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig =
    // Allowed in the foreground: the owner may have the app open beside the one shared from.
    HeadlessJsTaskConfig("BrainShareDrain", Arguments.createMap(), 120_000, true)
}
