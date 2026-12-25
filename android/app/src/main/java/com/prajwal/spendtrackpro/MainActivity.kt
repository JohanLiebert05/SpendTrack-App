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
import android.view.Display
import android.view.HapticFeedbackConstants
import android.view.View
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

    private val statementPickerLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode != Activity.RESULT_OK) {
            evalJs("window.__onStatementExtracted && window.__onStatementExtracted(null)")
            return@registerForActivityResult
        }
        val uris = mutableListOf<Uri>()
        result.data?.data?.let { uris.add(it) }
        result.data?.clipData?.let { clip ->
            for (i in 0 until clip.itemCount) {
                clip.getItemAt(i)?.uri?.let { uris.add(it) }
            }
        }
        if (uris.isEmpty()) {
            evalJs("window.__onStatementExtracted && window.__onStatementExtracted(null)")
            return@registerForActivityResult
        }
        evalJs("window.__onStatementProgress && window.__onStatementProgress('Reading ${uris.size} file(s) on-device…')")
        Thread {
            val payload = try {
                StatementExtractor.extractAll(this, uris)
            } catch (e: Exception) {
                JSONObject().put("error", e.message ?: "Failed to read selected file(s).")
            }
            val quoted = JSONObject.quote(payload.toString())
            evalJs("window.__onStatementExtracted && window.__onStatementExtracted($quoted)")
        }.start()
    }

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

        // Edge-to-edge layout + opt into the display's highest refresh rate (90/120/144Hz)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        requestHighestRefreshRate()

        rootContainer = FrameLayout(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.parseColor("#F6F7F9"))
        }

        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.TRANSPARENT)
            // Keep hardware compositor active (LAYER_TYPE_NONE lets Chromium manage GPU tiles directly)
            setLayerType(View.LAYER_TYPE_NONE, null)
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false
            isScrollbarFadingEnabled = true
            overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
                defaultFocusHighlightEnabled = false
            }
        }

        rootContainer.addView(webView)
        setContentView(rootContainer)

        // Safe-area padding for status bar, camera cutout, gesture bar, and IME keyboard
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
            offscreenPreRaster = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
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
                requestHighestRefreshRate()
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

    /**
     * Picks the highest refresh rate display mode matching the active physical resolution
     * so scrolling, charts, and transitions run smoothly at 90Hz / 120Hz / 144Hz where supported.
     */
    @Suppress("DEPRECATION")
    private fun requestHighestRefreshRate() {
        try {
            val activeDisplay: Display? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                display
            } else {
                windowManager.defaultDisplay
            }
            if (activeDisplay != null) {
                val current = activeDisplay.mode
                val bestMode = activeDisplay.supportedModes
                    .filter { it.physicalWidth == current.physicalWidth && it.physicalHeight == current.physicalHeight }
                    .maxByOrNull { it.refreshRate }
                if (bestMode != null && bestMode.modeId != window.attributes.preferredDisplayModeId) {
                    val attrs = window.attributes
                    attrs.preferredDisplayModeId = bestMode.modeId
                    window.attributes = attrs
                }
            }
        } catch (_: Exception) {
            // Leave system refresh-rate policy unchanged if display query is unavailable
        }
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
        webView.resumeTimers()
        requestHighestRefreshRate()
    }

    override fun onPause() {
        webView.pauseTimers()
        webView.onPause()
        super.onPause()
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
            if (isDark) Color.parseColor("#0B0D11") else Color.parseColor("#F6F7F9")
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
        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
        val pWebView = WebView(this)
        pWebView.settings.allowFileAccess = false
        pWebView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                return assetLoader.shouldInterceptRequest(request.url)
            }

            override fun onPageFinished(view: WebView, url: String?) {
                // Allow @font-face (NotoSans-Regular.ttf with ₹ U+20B9) to finish loading before PrintManager snapshots
                view.postDelayed({
                    val printManager = getSystemService(Context.PRINT_SERVICE) as? PrintManager
                    if (printManager != null) {
                        val cleanTitle = jobTitle.ifBlank { "SpendTrack Statement" }
                        val adapter = view.createPrintDocumentAdapter(cleanTitle)
                        printManager.print(cleanTitle, adapter, PrintAttributes.Builder().build())
                    }
                    printWebView = null
                }, 150)
            }
        }
        pWebView.loadDataWithBaseURL("https://appassets.androidplatform.net/www/", htmlContent, "text/html", "UTF-8", null)
        printWebView = pWebView
    }

    fun launchStatementPicker() {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            putExtra(
                Intent.EXTRA_MIME_TYPES,
                arrayOf("application/pdf", "image/png", "image/jpeg", "image/webp", "text/plain", "text/csv")
            )
        }
        try {
            statementPickerLauncher.launch(intent)
        } catch (_: Exception) {
            Toast.makeText(this, "No file picker available on this device.", Toast.LENGTH_SHORT).show()
        }
    }

    @Suppress("DEPRECATION")
    fun launchDeviceCredentialAuth() {
        val km = getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
        if (km == null || !km.isDeviceSecure) {
            evalJs("window.__onNativeAuthResult && window.__onNativeAuthResult(true)")
            return
        }
        val intent = km.createConfirmDeviceCredentialIntent(
            "Unlock SpendTrack",
            "Verify your identity to open your private ledger"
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
