package com.prajwal.spendtrackpro

import android.annotation.SuppressLint
import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.print.PrintAttributes
import android.print.PrintManager
import android.view.HapticFeedbackConstants
import android.view.ViewGroup
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.io.File

class MainActivity : AppCompatActivity() {

    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private var printWebView: WebView? = null

    private var fileUploadCallback: ValueCallback<Array<Uri>>? = null
    private var pendingSaveContent: String? = null
    private var pendingShortcutAction: String? = null
    private var pageReady = false

    private val openDocumentLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val cb = fileUploadCallback
        fileUploadCallback = null
        if (result.resultCode == Activity.RESULT_OK) {
            val dataUri = result.data?.data
            val clipData = result.data?.clipData
            val uris = mutableListOf<Uri>()
            if (dataUri != null) {
                uris.add(dataUri)
            } else if (clipData != null) {
                for (i in 0 until clipData.itemCount) {
                    clipData.getItemAt(i)?.uri?.let { uris.add(it) }
                }
            }
            cb?.onReceiveValue(if (uris.isNotEmpty()) uris.toTypedArray() else null)
        } else {
            cb?.onReceiveValue(null)
        }
    }

    private val saveDocumentLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val content = pendingSaveContent
        pendingSaveContent = null
        if (result.resultCode == Activity.RESULT_OK && content != null) {
            val targetUri = result.data?.data
            if (targetUri != null) {
                try {
                    contentResolver.openOutputStream(targetUri)?.use { out ->
                        out.write(content.toByteArray(Charsets.UTF_8))
                        out.flush()
                    }
                    evalJs("window.__onNativeExportSaved && window.__onNativeExportSaved(true)")
                } catch (_: Exception) {
                    Toast.makeText(this, "Could not save file.", Toast.LENGTH_SHORT).show()
                    evalJs("window.__onNativeExportSaved && window.__onNativeExportSaved(false)")
                }
            }
        }
    }

    @Suppress("DEPRECATION")
    private val deviceAuthLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val ok = result.resultCode == Activity.RESULT_OK
        evalJs("window.__onNativeAuthResult && window.__onNativeAuthResult($ok)")
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        WindowCompat.setDecorFitsSystemWindows(window, false)

        rootContainer = FrameLayout(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.parseColor("#090D16"))
        }

        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.TRANSPARENT)
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false
            overScrollMode = WebView.OVER_SCROLL_NEVER
        }

        rootContainer.addView(webView)
        setContentView(rootContainer)

        // Apply safe-area padding for status bar, display cutouts, navigation bar, and IME keyboard
        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, windowInsets ->
            val insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime()
            )
            view.setPadding(insets.left, insets.top, insets.right, insets.bottom)
            WindowInsetsCompat.CONSUMED
        }

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            allowContentAccess = true
            mediaPlaybackRequiresUserGesture = false
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            textZoom = 100
            cacheMode = WebSettings.LOAD_DEFAULT
            useWideViewPort = true
            loadWithOverviewMode = true
        }

        webView.addJavascriptInterface(SpendTrackBridge(this), "SpendTrackNative")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                return assetLoader.shouldInterceptRequest(request.url)
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val url = request.url
                if (url.host == "appassets.androidplatform.net") {
                    return false
                }
                return try {
                    startActivity(Intent(Intent.ACTION_VIEW, url))
                    true
                } catch (_: Exception) {
                    true
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                pageReady = true
                pendingShortcutAction?.let { act ->
                    pendingShortcutAction = null
                    dispatchShortcutToJs(act)
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                fileUploadCallback?.onReceiveValue(null)
                fileUploadCallback = filePathCallback
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(
                        Intent.EXTRA_MIME_TYPES,
                        arrayOf("application/json", "text/csv", "text/comma-separated-values", "text/plain")
                    )
                }
                return try {
                    openDocumentLauncher.launch(intent)
                    true
                } catch (_: Exception) {
                    fileUploadCallback = null
                    false
                }
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                webView.evaluateJavascript(
                    "(function(){ return window.__handleAndroidBack ? window.__handleAndroidBack() : false; })()"
                ) { result ->
                    if (result != "true") {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                        isEnabled = true
                    }
                }
            }
        })

        captureShortcutIntent(intent)
        webView.loadUrl("https://appassets.androidplatform.net/assets/www/index.html")
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        captureShortcutIntent(intent)
    }

    private fun captureShortcutIntent(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.scheme == "spendtrack" && data.host == "action") {
            val action = data.lastPathSegment ?: return
            if (pageReady) {
                dispatchShortcutToJs(action)
            } else {
                pendingShortcutAction = action
            }
        }
    }

    private fun dispatchShortcutToJs(action: String) {
        val quoted = JSONObject.quote(action)
        evalJs("window.__handleNativeShortcut && window.__handleNativeShortcut($quoted)")
    }

    fun evalJs(script: String) {
        webView.post {
            webView.evaluateJavascript(script, null)
        }
    }

    @Suppress("DEPRECATION")
    fun applySystemBarColors(bgHex: String, isDark: Boolean) {
        val parsed = try {
            Color.parseColor(bgHex)
        } catch (_: Exception) {
            if (isDark) Color.parseColor("#090D16") else Color.parseColor("#F8FAFC")
        }
        rootContainer.setBackgroundColor(parsed)
        window.statusBarColor = parsed
        window.navigationBarColor = parsed
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.navigationBarDividerColor = parsed
        }
        val controller = WindowInsetsControllerCompat(window, rootContainer)
        controller.isAppearanceLightStatusBars = !isDark
        controller.isAppearanceLightNavigationBars = !isDark
    }

    fun performHaptic(kind: String) {
        val constant = when (kind) {
            "medium", "success" -> HapticFeedbackConstants.CONTEXT_CLICK
            "heavy", "warning" -> HapticFeedbackConstants.LONG_PRESS
            else -> HapticFeedbackConstants.CLOCK_TICK
        }
        webView.performHapticFeedback(constant)
    }

    fun handleFileExport(filename: String, mimeType: String, content: String, mode: String) {
        val safeName = filename.replace(Regex("[^A-Za-z0-9._-]"), "_").ifBlank { "spendtrack-export.json" }
        if (mode == "save") {
            pendingSaveContent = content
            val createIntent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = mimeType.ifBlank { "application/octet-stream" }
                putExtra(Intent.EXTRA_TITLE, safeName)
            }
            try {
                saveDocumentLauncher.launch(createIntent)
                return
            } catch (_: Exception) {
                pendingSaveContent = null
                // Fall through to share sheet if storage framework unavailable
            }
        }

        try {
            val exportDir = File(cacheDir, "exports").apply { mkdirs() }
            val outFile = File(exportDir, safeName)
            outFile.writeText(content, Charsets.UTF_8)
            val uri = FileProvider.getUriForFile(
                this,
                "$packageName.fileprovider",
                outFile
            )
            val shareIntent = Intent(Intent.ACTION_SEND).apply {
                type = mimeType.ifBlank { "text/plain" }
                putExtra(Intent.EXTRA_STREAM, uri)
                putExtra(Intent.EXTRA_SUBJECT, safeName)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            startActivity(Intent.createChooser(shareIntent, "Export $safeName"))
        } catch (_: Exception) {
            Toast.makeText(this, "Unable to export file.", Toast.LENGTH_SHORT).show()
        }
    }

    fun printHtmlDocument(jobTitle: String, htmlContent: String) {
        val pWebView = WebView(this)
        pWebView.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView, url: String?) {
                val printManager = getSystemService(Context.PRINT_SERVICE) as? PrintManager
                if (printManager != null) {
                    val cleanTitle = jobTitle.ifBlank { "SpendTrack Financial Statement" }
                    val adapter = view.createPrintDocumentAdapter(cleanTitle)
                    printManager.print(cleanTitle, adapter, PrintAttributes.Builder().build())
                }
                printWebView = null
            }
        }
        pWebView.loadDataWithBaseURL("https://appassets.androidplatform.net/", htmlContent, "text/html", "UTF-8", null)
        printWebView = pWebView
    }

    @Suppress("DEPRECATION")
    fun launchDeviceCredentialAuth() {
        val km = getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
        if (km == null || !km.isDeviceSecure) {
            evalJs("window.__onNativeAuthResult && window.__onNativeAuthResult(true)")
            return
        }
        val intent = km.createConfirmDeviceCredentialIntent(
            "Unlock SpendTrack Pro",
            "Verify your identity to access your private financial ledger"
        )
        if (intent != null) {
            deviceAuthLauncher.launch(intent)
        } else {
            evalJs("window.__onNativeAuthResult && window.__onNativeAuthResult(true)")
        }
    }

    override fun onDestroy() {
        printWebView?.destroy()
        printWebView = null
        webView.destroy()
        super.onDestroy()
    }
}
