package com.morthemerrier.koalas

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.MutableContextWrapper
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import org.json.JSONArray
import org.json.JSONObject

/**
 * The web app, in the one WebView that the screen and the listening service share.
 * A command heard with the phone locked runs in the same page that is shown later, so all the
 * rules, the storage and the sync stay in one place: the JavaScript.
 * Everything here runs on the main thread.
 */
@SuppressLint("StaticFieldLeak") // holds an activity only between attach and detach
object Page {
    private const val HOST = "mor-the-merrier.github.io"
    private const val URL = "https://$HOST/family-app/"

    val main = Handler(Looper.getMainLooper())
    private var web: WebView? = null
    private var wrapper: MutableContextWrapper? = null
    private var failed = false
    var activity: MainActivity? = null
        private set

    @SuppressLint("SetJavaScriptEnabled")
    private fun web(context: Context): WebView = web ?: run {
        val app = context.applicationContext
        val w = MutableContextWrapper(app)
        val v = WebView(w)
        wrapper = w
        web = v
        failed = false
        v.settings.javaScriptEnabled = true
        v.settings.domStorageEnabled = true
        v.settings.mediaPlaybackRequiresUserGesture = false
        v.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        v.addJavascriptInterface(Bridge(app), "KoalasAndroid")
        v.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (request.url.scheme == "https" && request.url.host == HOST) return false
                try {
                    app.startActivity(Intent(Intent.ACTION_VIEW, request.url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                } catch (e: ActivityNotFoundException) {
                    Toast.makeText(app, "אין אפליקציה שפותחת את הקישור הזה", Toast.LENGTH_LONG).show()
                }
                return true
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) failed = true
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                Settings.note(app, "הדף נסגר על ידי המערכת")
                (view.parent as? ViewGroup)?.removeView(view)
                view.destroy()
                web = null
                activity?.showPage()
                return true
            }
        }
        v.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean =
                activity?.chooseFile(callback) ?: false
        }
        v.loadUrl(URL)
        v
    }

    fun attach(a: MainActivity, container: ViewGroup) {
        val v = web(a)
        activity = a
        wrapper?.baseContext = a // date pickers and lists need an activity
        (v.parent as? ViewGroup)?.removeView(v)
        container.addView(v, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        if (failed) {
            failed = false
            v.loadUrl(URL)
        }
    }

    fun detach(a: MainActivity) {
        if (activity !== a) return
        web?.let { (it.parent as? ViewGroup)?.removeView(it) }
        wrapper?.baseContext = a.applicationContext
        activity = null
    }

    fun back(): Boolean {
        val v = web ?: return false
        if (!v.canGoBack()) return false
        v.goBack()
        return true
    }

    /** Calls a function of window.koalas, waiting for the page if it is still loading. Null if it never came up. */
    fun call(context: Context, name: String, vararg args: Any, tries: Int = 40, result: (JSONObject?) -> Unit = {}) {
        val v = web(context)
        if (failed) {
            failed = false
            v.loadUrl(URL)
        }
        val list = JSONArray(args.toList()).toString()
        v.evaluateJavascript("window.koalas ? (koalas.$name(...$list) || {}) : null") { value ->
            if (value != null && value != "null") {
                result(runCatching { JSONObject(value) }.getOrNull())
            } else if (tries > 0) {
                main.postDelayed({ call(context, name, *args, tries = tries - 1, result = result) }, 250)
            } else {
                result(null)
            }
        }
    }

    /** Tells the page that the listening state changed, if there is a page. */
    fun changed() {
        web?.evaluateJavascript("window.koalas && koalas.androidChanged()", null)
    }

    /** What the web page can ask from the phone. Called on another thread. */
    private class Bridge(private val app: Context) {
        private var ears: Ears? = null

        @JavascriptInterface
        fun status(): String = JSONObject()
            .put("mode", Settings.mode(app))
            .put("state", ListenService.state)
            .put("battery", Settings.batteryUsed(app))
            .put("diary", Settings.diary(app))
            .put("wake", ListenService.WAKE_PHRASE)
            .toString()

        @JavascriptInterface
        fun setMode(mode: String) {
            main.post { activity?.changeMode(mode) }
        }

        @JavascriptInterface
        fun listen() {
            main.post {
                val a = activity ?: return@post
                a.withMicrophone { allowed ->
                    if (!allowed) {
                        heard(emptyList(), "not-allowed")
                        return@withMicrophone
                    }
                    ListenService.running?.hold(true)
                    val e = ears ?: Ears(app).also { ears = it }
                    e.listen(
                        onPartial = { text -> web?.evaluateJavascript("koalas.partly(${JSONObject.quote(text)})", null) },
                        onDone = { guesses, error ->
                            ListenService.running?.hold(false)
                            heard(guesses, error)
                        },
                    )
                }
            }
        }

        private fun heard(guesses: List<String>, error: String?) {
            val what = if (error == null) "null" else JSONObject.quote(error)
            web?.evaluateJavascript("koalas.heard(${JSONArray(guesses)}, $what)", null)
        }

        @JavascriptInterface
        fun stopListening() {
            main.post {
                ears?.cancel()
                ListenService.running?.hold(false)
            }
        }

        @JavascriptInterface
        fun timers(list: String) = Timers.show(app, list)

        @JavascriptInterface
        fun share(text: String) {
            main.post {
                val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
                activity?.startActivity(Intent.createChooser(send, null))
            }
        }

        /** Saves a backup file to Downloads. */
        @JavascriptInterface
        fun save(name: String, text: String): Boolean = runCatching {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, name)
                put(MediaStore.Downloads.MIME_TYPE, "application/json")
            }
            val uri = app.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)!!
            app.contentResolver.openOutputStream(uri)!!.use { it.write(text.toByteArray()) }
        }.isSuccess
    }
}
