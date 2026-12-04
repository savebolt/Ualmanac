package id.ac.upnvj.leads.app

import android.app.Activity
import android.app.Application
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.Display
import android.view.WindowManager

/**
 * Asks the window to run at the fastest refresh rate the panel offers.
 *
 * Why this is an Application and not code in MainActivity: MainActivity.kt lives
 * in gen/android, which `tauri android init` regenerates from a template, so
 * anything written into it is lost on the next init without warning. The
 * manifest names this class instead (scripts/android-build.mjs enforces the
 * attribute), so the behaviour survives a regeneration.
 *
 * What it can and cannot do:
 *
 * - It is a *request*. SurfaceFlinger and the vendor's display policy still own
 *   the decision. A user who set the system refresh rate to 60, or a device in
 *   battery saver, keeps 60 — Android has no API that overrides the user.
 *   Some vendor builds additionally publish `mIgnorePreferredRefreshRate: true`,
 *   in which case the frame-rate request is the only knob with any effect.
 * - There is no "90" here on purpose. Panels expose a fixed list of modes (the
 *   test device offers 60 and 120), so asking for a literal 90 would fall back
 *   to 60. The highest supported mode is the correct request; a 90Hz phone then
 *   gets 90 and a 120Hz phone gets 120.
 */
class LeadsApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        registerActivityLifecycleCallbacks(
            object : ActivityLifecycleCallbacks {
                override fun onActivityResumed(activity: Activity) {
                    applyFastestRefreshRate(activity)
                }

                override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
                override fun onActivityStarted(activity: Activity) = Unit
                override fun onActivityPaused(activity: Activity) = Unit
                override fun onActivityStopped(activity: Activity) = Unit
                override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
                override fun onActivityDestroyed(activity: Activity) = Unit
            },
        )
    }

    private fun applyFastestRefreshRate(activity: Activity) {
        val window = activity.window ?: return
        // `Activity.getDisplay()` is API 30 while minSdk here is 24, so the
        // deprecated window-manager accessor has to stay for the older half.
        // Both return the display the window is on, which is what the mode list
        // has to come from.
        val display: Display = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            activity.display ?: return
        } else {
            @Suppress("DEPRECATION")
            activity.windowManager?.defaultDisplay ?: return
        }
        val fastest = display.supportedModes.maxByOrNull { it.refreshRate } ?: return
        val target = fastest.refreshRate

        // Both knobs are requests and different OEMs honour different ones, so
        // both are set. preferredDisplayModeId (API 23) picks the exact mode;
        // preferredRefreshRate is the older float form some vendors still read.
        val attributes: WindowManager.LayoutParams = window.attributes
        if (attributes.preferredDisplayModeId != fastest.modeId) {
            attributes.preferredDisplayModeId = fastest.modeId
            attributes.preferredRefreshRate = target
            window.attributes = attributes
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            // Frame-rate boosting on touch: when the panel idles slow and only
            // ramps up for interaction, this lets a scroll start at the fast
            // rate instead of easing into it. That is the interaction this app
            // is made of. The Java getter is `getFrameRateBoostOnTouchEnabled`,
            // so the Kotlin property drops the `is`.
            runCatching { window.frameRateBoostOnTouchEnabled = true }
            // The per-view-tree request. Wrapped: an OEM WebView that rejects
            // the call must not take the activity down on resume.
            runCatching { window.decorView.setRequestedFrameRate(target) }
        }

        Log.i("LeADS", "refresh: requesting ${target}Hz (mode ${fastest.modeId} of ${display.supportedModes.size})")
    }
}
