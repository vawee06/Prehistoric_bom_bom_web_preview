package com.prehistorictribes.nativeapp.audio

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import java.util.concurrent.Executors
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.sin

/**
 * Lightweight procedural native PCM sound engine.
 * Runs off the main/render thread with zero Web Audio drift over long matches.
 */
class SoundEngine {
    private val sampleRate = 22050
    private val executor = Executors.newSingleThreadExecutor()
    @Volatile var enabled: Boolean = true

    fun playTap() = playTone(520.0, 0.055, 0.16)
    fun playHit() = playTone(165.0, 0.08, 0.22, dropTo = 75.0)
    fun playBuild() = playTone(310.0, 0.12, 0.20, dropTo = 460.0)
    fun playForge() = playTone(740.0, 0.14, 0.18, dropTo = 390.0)
    fun playHorn() = playTone(220.0, 0.28, 0.24, dropTo = 260.0)
    fun playThunder() = playNoise(0.45, 0.22)

    private fun playTone(freq: Double, durSec: Double, gain: Double, dropTo: Double = freq) {
        if (!enabled) return
        executor.execute {
            try {
                val count = (sampleRate * durSec).toInt().coerceAtLeast(1)
                val samples = ShortArray(count)
                var phase = 0.0
                for (i in 0 until count) {
                    val t = i.toDouble() / count
                    val f = freq + (dropTo - freq) * t
                    phase += 2.0 * PI * f / sampleRate
                    val env = exp(-t * 4.2) * (1.0 - t * 0.2)
                    samples[i] = (sin(phase) * env * gain * Short.MAX_VALUE).toInt().coerceIn(
                        Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()
                    ).toShort()
                }
                writeBuffer(samples)
            } catch (_: Throwable) {
            }
        }
    }

    private fun playNoise(durSec: Double, gain: Double) {
        if (!enabled) return
        executor.execute {
            try {
                val count = (sampleRate * durSec).toInt().coerceAtLeast(1)
                val samples = ShortArray(count)
                var seed = (System.nanoTime() and 0x7FFFFFFFL).toInt()
                var lp = 0.0
                for (i in 0 until count) {
                    seed = seed * 1103515245 + 12345
                    val white = ((seed ushr 16) and 0x7FFF).toDouble() / 16384.0 - 1.0
                    lp = lp * 0.88 + white * 0.12
                    val t = i.toDouble() / count
                    val env = exp(-t * 3.0)
                    samples[i] = (lp * env * gain * Short.MAX_VALUE).toInt().coerceIn(
                        Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()
                    ).toShort()
                }
                writeBuffer(samples)
            } catch (_: Throwable) {
            }
        }
    }

    private fun writeBuffer(samples: ShortArray) {
        val byteLen = samples.size * 2
        val track = AudioTrack.Builder()
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_GAME)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
            )
            .setAudioFormat(
                AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(sampleRate)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .build()
            )
            .setTransferMode(AudioTrack.MODE_STATIC)
            .setBufferSizeInBytes(byteLen)
            .build()
        track.write(samples, 0, samples.size)
        track.play()
        Thread.sleep((samples.size * 1000L / sampleRate) + 30L)
        track.release()
    }

    fun shutdown() {
        enabled = false
        executor.shutdownNow()
    }
}
