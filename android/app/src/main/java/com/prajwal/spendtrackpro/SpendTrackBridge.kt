package com.prajwal.spendtrackpro

import android.app.KeyguardManager
import android.content.Context
import android.webkit.JavascriptInterface

class SpendTrackBridge(private val activity: MainActivity) {

    @JavascriptInterface
    fun isNativeApp(): Boolean = true

    @JavascriptInterface
    fun getAppVersion(): String = "1.2.0"

    @JavascriptInterface
    fun isDeviceAuthAvailable(): Boolean {
        val km = activity.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
        return km?.isDeviceSecure == true
    }

    @JavascriptInterface
    fun authenticateDevice() {
        activity.runOnUiThread {
            activity.launchDeviceCredentialAuth()
        }
    }

    @JavascriptInterface
    fun setSystemBars(bgHex: String, isDark: Boolean) {
        activity.runOnUiThread {
            activity.applySystemBarColors(bgHex, isDark)
        }
    }

    @JavascriptInterface
    fun haptic(kind: String) {
        activity.runOnUiThread {
            activity.performHaptic(kind)
        }
    }

    @JavascriptInterface
    fun saveOrShareFile(filename: String, mimeType: String, content: String, mode: String) {
        activity.runOnUiThread {
            activity.handleFileExport(filename, mimeType, content, mode)
        }
    }

    @JavascriptInterface
    fun printReport(jobTitle: String, htmlContent: String) {
        activity.runOnUiThread {
            activity.printHtmlDocument(jobTitle, htmlContent)
        }
    }

    @JavascriptInterface
    fun pickStatementFiles() {
        activity.runOnUiThread {
            activity.launchStatementPicker()
        }
    }
}
