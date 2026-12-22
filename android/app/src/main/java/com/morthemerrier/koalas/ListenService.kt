package com.morthemerrier.koalas

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.BatteryManager
import android.os.IBinder
import android.os.PowerManager
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import org.json.JSONArray
import org.json.JSONObject
import org.vosk.Model
import org.vosk.Recognizer
import org.vosk.android.RecognitionListener
import org.vosk.android.SpeechService
import org.vosk.android.StorageService
import java.util.Calendar
import java.util.Locale

/**
 * Listens for the wake phrase with the screen off, hears one Hebrew command, and gives it to the page.
 *
 *   waiting for the phrase (on the phone, Vosk) → beep → one sentence (the phone's recognizer) → Page → sound
 *
 * Only one of the two can hold the microphone, so each stage closes before the next one opens.
 */
class ListenService : Service() {

    companion object {
        /** What to say, as shown in the app. */
        const val WAKE_PHRASE = "היי קואלה"
        /**
         * What the small English model hears. It knows only English words; an unknown one is dropped
         * from the phrase. The second phrase is a backup.
         */
        private val WAKE_SOUNDS = listOf("hey koala", "hey computer")
        /**
         * Something else for the model to choose when it only sounds alike. Tried on synthetic Hebrew
         * speech: with it 39 of 40 calls were heard and none of 71 other sentences; without it 13 were.
         */
        private val DECOYS = listOf("hey cola")
        private const val WAKE_CONFIDENCE = 0.6
        private const val SAMPLE_RATE = 16000f
        private const val CHANNEL = "listening"
        private const val COMMAND = "command"
        private const val UNDO = "undo"
        private const val GOOGLE_VOICE = "com.google.android.tts"
        private const val ASLEEP = "ממתין לטעינה"

        /** The service while it runs; main thread. */
        var running: ListenService? = null
            private set

        /** Shown in the app. */
        @Volatile
        var state = "כבוי"
            private set

        fun start(c: Context) {
            c.startForegroundService(Intent(c, ListenService::class.java))
        }

        fun stop(c: Context) {
            c.stopService(Intent(c, ListenService::class.java))
            Page.changed()
        }

        fun notification(c: Context, title: String, text: String): Notification.Builder {
            c.getSystemService(NotificationManager::class.java)
                .createNotificationChannel(NotificationChannel(CHANNEL, "הקשבה", NotificationManager.IMPORTANCE_LOW))
            val open = PendingIntent.getActivity(c, 0, Intent(c, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
            return Notification.Builder(c, CHANNEL)
                .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setContentTitle(title)
                .setContentText(text)
                .setContentIntent(open)
                .setShowWhen(false)
        }
    }

    private val main = Page.main
    private var model: Model? = null
    private var loading = false
    private var wakeRecognizer: Recognizer? = null
    private var wakeEars: SpeechService? = null
    private var lock: PowerManager.WakeLock? = null
    private lateinit var ears: Ears
    private var voice: TextToSpeech? = null
    private var canSpeak = false
    private var charging = false
    private var held = false // the app itself is using the microphone
    private var busy = false // hearing or carrying out a command
    private var closed = false
    private var last = ""
    private var canUndo = false

    private val power = object : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) {
            charging = i.action == Intent.ACTION_POWER_CONNECTED
            Settings.batteryMark(c)
            update()
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        running = this
        ears = Ears(this)
        val battery = registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        charging = (battery?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0) != 0
        registerReceiver(power, IntentFilter(Intent.ACTION_POWER_CONNECTED).apply { addAction(Intent.ACTION_POWER_DISCONNECTED) })
        lock = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Koalas:listen")
        openVoice(GOOGLE_VOICE)
        getSystemService(NotificationManager::class.java).cancel(2)
        Settings.batteryMark(this)
        Settings.note(this, "ההקשבה הופעלה")
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForeground(1, current(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        when (intent?.action) {
            COMMAND -> if (!busy && !held) begin("כפתור")
            UNDO -> undo()
            else -> update()
        }
        return START_NOT_STICKY // Android wouldn't allow the microphone after a restart
    }

    override fun onDestroy() {
        closed = true
        running = null
        unregisterReceiver(power)
        ears.cancel()
        stopWake()
        model?.close()
        voice?.shutdown()
        state = "כבוי"
        Settings.note(this, "ההקשבה נעצרה")
        Page.changed()
        super.onDestroy()
    }

    /** The app opened the microphone (true) or finished with it (false). */
    fun hold(on: Boolean) {
        if (on && busy) {
            ears.cancel()
            busy = false
        }
        held = on
        update()
    }

    /** Opens or closes the wake phrase stage, as the settings and the situation require. */
    private fun update() {
        if (closed) return
        val wanted = Settings.mode(this) != Settings.CHARGING || charging
        if (wanted && !held && !busy) startWake() else stopWake()
        lock?.let {
            if (wanted && !it.isHeld) it.acquire()
            if (!wanted && it.isHeld) it.release()
        }
        show(if (!wanted) ASLEEP else if (busy) "מקשיב לפקודה" else "מחכה ל-\"$WAKE_PHRASE\"")
    }

    private fun show(text: String) {
        state = text
        getSystemService(NotificationManager::class.java).notify(1, current())
        Page.changed()
    }

    private fun current(): Notification {
        fun action(name: String, title: String, id: Int): Notification.Action {
            val intent = PendingIntent.getService(this, id, Intent(this, ListenService::class.java).setAction(name), PendingIntent.FLAG_IMMUTABLE)
            return Notification.Action.Builder(null, title, intent).build()
        }
        val b = notification(this, state, last).setOngoing(true).setVisibility(Notification.VISIBILITY_PUBLIC)
            .addAction(action(COMMAND, "פקודה קולית", 1))
        if (canUndo) b.addAction(action(UNDO, "ביטול האחרונה", 2))
        return b.build()
    }

    // ---------- stage 1: the wake phrase ----------

    private fun startWake() {
        if (wakeEars != null) return
        val m = model
        if (m == null) {
            if (loading) return
            loading = true
            StorageService.unpack(this, "model-en-us", "model", { loaded ->
                loading = false
                if (closed) loaded.close() else {
                    model = loaded
                    update()
                }
            }, { e ->
                loading = false
                problem("טעינת מודל ההקשבה נכשלה: ${e.message}")
            })
            return
        }
        try {
            val r = Recognizer(m, SAMPLE_RATE, JSONArray(WAKE_SOUNDS + DECOYS + "[unk]").toString())
            r.setWords(true) // adds a confidence to every word
            wakeRecognizer = r
            wakeEars = SpeechService(r, SAMPLE_RATE).also { it.startListening(wakeListener) }
        } catch (e: Exception) {
            stopWake()
            problem("המיקרופון לא נפתח: ${e.message}")
            main.postDelayed({ update() }, 30_000)
        }
    }

    private fun stopWake() {
        wakeEars?.stop()
        wakeEars?.shutdown()
        wakeEars = null
        wakeRecognizer?.close()
        wakeRecognizer = null
        if (closed) lock?.let { if (it.isHeld) it.release() }
    }

    private val wakeListener = object : RecognitionListener {
        // Only a finished phrase counts, not a guess in the middle of talking: fewer false alarms.
        override fun onPartialResult(hypothesis: String?) = Unit
        override fun onResult(hypothesis: String?) = check(hypothesis)
        override fun onFinalResult(hypothesis: String?) = Unit
        override fun onTimeout() = Unit
        override fun onError(e: Exception?) {
            main.post {
                stopWake()
                problem("ההקשבה נקטעה: ${e?.message}")
                main.postDelayed({ update() }, 5_000)
            }
        }

        private fun check(json: String?) {
            if (json == null || busy || closed || wakeEars == null) return
            val heard = JSONObject(json)
            val phrase = WAKE_SOUNDS.firstOrNull { heard.optString("text").contains(it) } ?: return
            val words = heard.optJSONArray("result") ?: JSONArray()
            val sure = (0 until words.length()).map { words.getJSONObject(it) }
                .filter { it.optString("word") in phrase.split(" ") }
                .minOfOrNull { it.optDouble("conf", 1.0) } ?: 1.0
            val text = "$phrase, ${"%.2f".format(Locale.US, sure)}"
            if (sure >= WAKE_CONFIDENCE) begin(text) else Settings.note(this@ListenService, "אולי קראו לי ($text)")
        }
    }

    // ---------- stage 2: the command ----------

    private fun begin(how: String) {
        busy = true
        Settings.note(this, "התעוררתי ($how)")
        // Closing the microphone inside its own callback isn't safe.
        main.post {
            update()
            tone(ToneGenerator.TONE_PROP_BEEP2, 150)
            main.postDelayed({ hear() }, 400)
        }
    }

    private fun hear() {
        if (closed || !busy) return
        ears.listen { guesses, error ->
            if (error != null) {
                Settings.note(this, "לא נשמעה פקודה: $error")
                last = when (error) {
                    "network" -> "אין אינטרנט לזיהוי הדיבור"
                    "language" -> "זיהוי הדיבור בטלפון לא תומך בעברית"
                    "not-allowed" -> "המערכת חסמה את המיקרופון"
                    "no-speech", "timeout" -> "לא שמעתי פקודה"
                    else -> "זיהוי הדיבור נכשל ($error)"
                }
                tone(ToneGenerator.TONE_PROP_NACK, 300)
                rest()
            } else {
                Settings.note(this, "נשמע: ${guesses.first()}")
                Page.call(this, "command", JSONArray(guesses)) { result -> answer(result) }
            }
        }
    }

    private fun answer(result: JSONObject?) {
        if (closed) return
        if (result == null) {
            last = "הדף לא נטען, הפקודה לא נרשמה"
            Settings.note(this, last)
            tone(ToneGenerator.TONE_PROP_NACK, 300)
            rest()
            return
        }
        last = result.optString("text")
        Settings.note(this, last)
        if (result.optBoolean("needSide")) {
            show("מאיזה צד? אפשר לענות עכשיו")
            say(last, ToneGenerator.TONE_PROP_PROMPT) { main.postDelayed({ hear() }, 250) }
            return
        }
        val ok = result.optBoolean("ok")
        canUndo = result.optBoolean("canUndo")
        tone(if (ok) ToneGenerator.TONE_PROP_ACK else ToneGenerator.TONE_PROP_NACK, 300)
        if (result.optBoolean("say")) main.postDelayed({ say(last, null) { rest() } }, 400) else rest()
    }

    private fun rest() {
        main.postDelayed({
            busy = false
            update()
        }, 500)
    }

    private fun undo() {
        canUndo = false
        Page.call(this, "undo") { result ->
            last = result?.optString("text") ?: "הביטול לא הצליח"
            Settings.note(this, last)
            update()
        }
    }

    private fun problem(text: String) {
        last = text
        Settings.note(this, text)
        show("ההקשבה לא פועלת")
    }

    // ---------- sounds ----------

    /** Google's voice speaks Hebrew; Samsung's, often the default, may not. Falls back to the default. */
    private fun openVoice(engine: String?) {
        voice = TextToSpeech(this, { status ->
            main.post { // it can report back before the constructor has returned
                val v = voice
                if (closed || v == null) return@post
                val hebrew = if (status == TextToSpeech.SUCCESS) v.setLanguage(Locale("he", "IL")) else TextToSpeech.LANG_NOT_SUPPORTED
                canSpeak = hebrew >= TextToSpeech.LANG_AVAILABLE
                Settings.note(this, "קול בעברית: ${if (canSpeak) "יש" else "אין"} (${engine ?: "ברירת מחדל"}, $status, $hebrew)")
                if (!canSpeak && engine != null) {
                    v.shutdown()
                    openVoice(null)
                }
            }
        }, engine)
    }

    private fun night() = Calendar.getInstance().get(Calendar.HOUR_OF_DAY).let { it >= 20 || it < 8 }

    private fun tone(type: Int, ms: Int) {
        val t = runCatching { ToneGenerator(AudioManager.STREAM_MUSIC, if (night()) 25 else 60) }.getOrNull() ?: return
        t.startTone(type, ms)
        main.postDelayed({ t.release() }, ms + 200L)
    }

    /** Speaks, or plays the tone when there is no Hebrew voice, and goes on when it is over. */
    private fun say(text: String, otherwise: Int?, then: () -> Unit) {
        val v = voice
        if (v == null || !canSpeak) {
            otherwise?.let { tone(it, 400) }
            main.postDelayed(then, 700)
            return
        }
        var once = false
        val next = Runnable { if (!once) { once = true; then() } }
        v.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(id: String?) = Unit
            override fun onDone(id: String?) { main.post(next) }
            @Deprecated("Deprecated in Java")
            override fun onError(id: String?) { main.post(next) }
        })
        v.speak(text, TextToSpeech.QUEUE_FLUSH, null, "answer")
        main.postDelayed(next, 12_000) // in case the voice never reports back
    }
}
