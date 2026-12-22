package com.morthemerrier.koalas

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/**
 * Hears one Hebrew sentence with the phone's speech recognizer, which stops by itself after a
 * short silence. The timers here are only for a recognizer that got stuck. Main thread only.
 */
class Ears(private val context: Context) {
    private val main = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var done: ((List<String>, String?) -> Unit)? = null
    private val timeout = Runnable { finish(emptyList(), "timeout") }
    private val limit = Runnable { finish(emptyList(), "timeout") }

    private companion object {
        const val SILENCE = 3_500L // a pause this long ends the sentence; the recognizer may use its own value
        const val STUCK = 10_000L // nothing at all heard for this long
        const val LIMIT = 60_000L // never keep the microphone open longer
    }

    private fun stillTalking() {
        main.removeCallbacks(timeout)
        if (done != null) main.postDelayed(timeout, STUCK)
    }

    /** onDone gets the guesses, best first, or an error name. It is called exactly once, unless cancelled. */
    fun listen(onPartial: (String) -> Unit = {}, onDone: (List<String>, String?) -> Unit) {
        cancel()
        done = onDone
        if (!SpeechRecognizer.isRecognitionAvailable(context)) {
            main.post { finish(emptyList(), "unsupported") }
            return
        }
        val google = google()
        val r = if (google != null) SpeechRecognizer.createSpeechRecognizer(context, google) else SpeechRecognizer.createSpeechRecognizer(context)
        recognizer = r
        r.setRecognitionListener(object : RecognitionListener {
            override fun onResults(results: Bundle?) {
                val guesses = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty()
                finish(guesses, if (guesses.isEmpty()) "no-speech" else null)
            }
            override fun onPartialResults(partial: Bundle?) {
                stillTalking()
                partial?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.let(onPartial)
            }
            override fun onError(error: Int) = finish(emptyList(), name(error))
            override fun onReadyForSpeech(params: Bundle?) = Unit
            override fun onBeginningOfSpeech() = stillTalking()
            override fun onRmsChanged(rms: Float) = Unit
            override fun onBufferReceived(buffer: ByteArray?) = Unit
            override fun onEndOfSpeech() = Unit
            override fun onEvent(type: Int, params: Bundle?) = Unit
        })
        r.startListening(
            Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "he-IL")
                .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5)
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, SILENCE)
                .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, SILENCE)
                .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName)
        )
        stillTalking()
        main.postDelayed(limit, LIMIT)
    }

    fun cancel() {
        done = null
        close()
    }

    private fun finish(guesses: List<String>, error: String?) {
        val callback = done ?: return
        done = null
        close()
        callback(guesses, error)
    }

    private fun close() {
        main.removeCallbacks(timeout)
        main.removeCallbacks(limit)
        recognizer?.destroy()
        recognizer = null
    }

    /** Google's recognizer knows Hebrew; the phone's default may be Samsung's. */
    private fun google(): ComponentName? =
        context.packageManager.queryIntentServices(Intent("android.speech.RecognitionService"), 0)
            .map { it.serviceInfo }
            .firstOrNull { it.packageName == "com.google.android.googlequicksearchbox" }
            ?.let { ComponentName(it.packageName, it.name) }

    private fun name(error: Int) = when (error) {
        SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "no-speech"
        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "network"
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "not-allowed"
        12, 13 -> "language" // ERROR_LANGUAGE_NOT_SUPPORTED, ERROR_LANGUAGE_UNAVAILABLE (Android 12)
        else -> "error-$error"
    }
}
