package com.example.ui.splash

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.os.Build
import android.provider.Settings
import android.util.AttributeSet
import android.view.View
import android.view.animation.LinearInterpolator
import android.animation.ValueAnimator
import com.example.R
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin

/**
 * Guardian AI — the animated mascot badge.
 *
 * COPY TO: app/src/main/java/com/example/ui/splash/BadgeAnimView.kt
 *
 * Why a custom View and not two ImageViews:
 *
 *   The sparkle sits ON the badge's green plate, at a fixed, off-centre
 *   position (upper-left, on the hat brim's diagonal). To twinkle it we need
 *   it as its own layer, which means drawing the plate *without* it
 *   (`guardian_splash_mark_plain`) and then drawing the sparkle back on top
 *   (`guardian_sparkle_layer`). Both bitmaps are 512x512 and share one
 *   coordinate space, so the only correct way to draw them is with the SAME
 *   destination rect. A layout with two ImageViews would need their bounds kept
 *   in perfect registration at every density — this View makes that
 *   impossible to get wrong.
 *
 * Motion (see PLAN_SPLASH_SCREEN.md §3):
 *
 *   entry   0 ms   halo blooms and fades
 *         120 ms   plate scale 0.88 -> 1.0, easeOutBack(1.30)
 *         200 ms   glow alpha 0 -> 0.46
 *         560 ms   sparkle scale 0 -> 1.0, easeOutBack(2.40)
 *         780 ms   idle loops begin
 *
 *   idle  breathe  3200 ms sine, scale 1.000 <-> 1.018
 *         twinkle  2600 ms cosine, alpha 0.72 <-> 1.00, scale 0.94 <-> 1.06
 *
 *   Both idle loops are phase-offset so the screen never pulses as a whole.
 *
 * Reduced motion: if animators are disabled the View draws the settled frame
 * and starts nothing.
 */
class BadgeAnimView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0,
) : View(context, attrs, defStyleAttr) {

    // ── Tunables, mirrored from the plan so they are reviewable in one place ──
    private companion object {
        const val MARK_START_MS = 120L
        const val MARK_DUR_MS = 620L
        const val GLOW_START_MS = 200L
        const val GLOW_DUR_MS = 700L
        const val SPARK_START_MS = 560L
        const val SPARK_DUR_MS = 460L
        const val HALO_OUT_MS = 760L
        const val HALO_OUT_DUR_MS = 420L
        const val IDLE_START_MS = 780L

        const val BREATHE_PERIOD_MS = 3200L
        const val BREATHE_AMP = 0.018f
        const val TWINKLE_PERIOD_MS = 2600L
        const val GLOW_ALPHA = 0.46f

        /** Badge occupies this fraction of the view's shorter side. */
        const val BADGE_FRACTION = 0.40f
        /** Badge centre, as a fraction of view height. */
        const val BADGE_CY = 0.345f

        /** Sparkle bbox inside the 512 master, from meta.json. */
        const val SPARK_L = 106f
        const val SPARK_T = 81f
        const val SPARK_R = 174f
        const val SPARK_B = 150f
        const val MASTER = 512f

        const val TWO_PI = (Math.PI * 2).toFloat()
    }

    private val markBmp: Bitmap? by lazy { decode(R.drawable.guardian_splash_mark_plain) }
    private val sparkBmp: Bitmap? by lazy { decode(R.drawable.guardian_sparkle_layer) }
    private val glowBmp: Bitmap? by lazy { decode(R.drawable.guardian_glow) }

    private val paint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
    private val glowPaint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
    private val dst = RectF()
    private val glowDst = RectF()
    private val sparkDst = RectF()
    private val sparkSrc = Rect(
        SPARK_L.toInt(),
        SPARK_T.toInt(),
        SPARK_R.toInt(),
        SPARK_B.toInt(),
    )

    private var elapsedMs = 0L
    private var startNanos = 0L
    private var running = false

    private val ticker = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = 10_000L
        repeatCount = ValueAnimator.INFINITE
        interpolator = LinearInterpolator()
        addUpdateListener {
            if (startNanos == 0L) startNanos = System.nanoTime()
            elapsedMs = (System.nanoTime() - startNanos) / 1_000_000L
            invalidate()
        }
    }

    private fun decode(id: Int): Bitmap? =
        BitmapFactory.decodeResource(resources, id, BitmapFactory.Options().apply {
            inScaled = false
            inPreferredConfig = Bitmap.Config.ARGB_8888
        })

    /** Start (or restart) the entry sequence. Safe to call more than once. */
    fun play() {
        if (running) return
        if (!animationsEnabled()) {
            // Reduced motion: paint the settled frame, start nothing.
            elapsedMs = Long.MAX_VALUE
            invalidate()
            return
        }
        running = true
        startNanos = 0L
        ticker.start()
    }

    private fun animationsEnabled(): Boolean =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ValueAnimator.areAnimatorsEnabled()
        } else {
            Settings.Global.getFloat(
                context.contentResolver,
                Settings.Global.ANIMATOR_DURATION_SCALE,
                1f,
            ) != 0f
        }

    fun stop() {
        running = false
        ticker.cancel()
    }

    override fun onDetachedFromWindow() {
        stop()
        super.onDetachedFromWindow()
    }

    override fun onDraw(canvas: Canvas) {
        val mark = markBmp ?: return
        val w = width.toFloat()
        val h = height.toFloat()
        if (w <= 0f || h <= 0f) return

        val t = if (elapsedMs == Long.MAX_VALUE) IDLE_START_MS + 1 else elapsedMs
        val badgeBase = min(w, h) * BADGE_FRACTION
        val cx = w / 2f
        val cy = h * BADGE_CY

        // ── glow ─────────────────────────────────────────────────────────────
        val gk = easeOutCubic(clamp01((t - GLOW_START_MS) / GLOW_DUR_MS.toFloat()))
        val glow = glowBmp
        if (glow != null && gk > 0f) {
            val gw = badgeBase * 2.30f
            glowPaint.alpha = (255 * GLOW_ALPHA * gk).toInt().coerceIn(0, 255)
            glowDst.set(cx - gw / 2f, cy - gw / 2f, cx + gw / 2f, cy + gw / 2f)
            canvas.drawBitmap(glow, null, glowDst, glowPaint)
        }

        // ── plate entrance + idle breathe ────────────────────────────────────
        val enterK = if (t < MARK_START_MS) 0f
        else easeOutBack(clamp01((t - MARK_START_MS) / MARK_DUR_MS.toFloat()), 1.30f)
        if (enterK <= 0f) return

        val markAlpha = clamp01((t - MARK_START_MS) / (MARK_DUR_MS * 0.55f))
        var breathe = 1f
        if (t > IDLE_START_MS) {
            val ph = (t - IDLE_START_MS) / BREATHE_PERIOD_MS.toFloat() * TWO_PI
            breathe = 1f + BREATHE_AMP * sin(ph)
        }

        val scale = (0.88f + 0.12f * enterK) * breathe
        val size = badgeBase * scale
        dst.set(cx - size / 2f, cy - size / 2f, cx + size / 2f, cy + size / 2f)

        paint.alpha = (255 * markAlpha).toInt().coerceIn(0, 255)
        canvas.drawBitmap(mark, null, dst, paint)

        // ── sparkle: pop, then twinkle ───────────────────────────────────────
        val pop = clamp01((t - SPARK_START_MS) / SPARK_DUR_MS.toFloat())
        if (pop <= 0f) return

        val popK = easeOutBack(pop, 2.40f)
        var twAlpha = 1f
        var twScale = 1f
        if (t > SPARK_START_MS + SPARK_DUR_MS) {
            val ph = (t - SPARK_START_MS) / TWINKLE_PERIOD_MS.toFloat() * TWO_PI
            twAlpha = 0.86f + 0.14f * (0.5f + 0.5f * cos(ph))
            twScale = 1.00f + 0.06f * (0.5f + 0.5f * cos(ph))
        }

        // The sparkle shares the master's 512-space with the mark, so we map its
        // bounding box through the SAME destination rect. Scaling happens about
        // the sparkle's own centre so the pop reads as happening in place.
        val unit = size / MASTER
        val pcx = cx + ((SPARK_L + SPARK_R) / 2f - MASTER / 2f) * unit
        val pcy = cy + ((SPARK_T + SPARK_B) / 2f - MASTER / 2f) * unit
        val halfW = (SPARK_R - SPARK_L) / 2f * unit * popK * twScale
        val halfH = (SPARK_B - SPARK_T) / 2f * unit * popK * twScale
        sparkDst.set(pcx - halfW, pcy - halfH, pcx + halfW, pcy + halfH)

        val spark = sparkBmp ?: return
        paint.alpha = (255 * twAlpha * markAlpha).toInt().coerceIn(0, 255)
        canvas.drawBitmap(spark, sparkSrc, sparkDst, paint)
    }

    // ── easing ───────────────────────────────────────────────────────────────
    private fun clamp01(v: Float) = v.coerceIn(0f, 1f)

    private fun easeOutCubic(x: Float): Float = 1f - (1f - x) * (1f - x) * (1f - x)

    /**
     * Overshoot ease. [s] = 1.30 -> ~3 % overshoot (the plate "lands").
     * [s] = 2.40 -> the sparkle "pops".
     */
    private fun easeOutBack(x: Float, s: Float): Float {
        val p = x - 1f
        return p * p * ((s + 1f) * p + s) + 1f
    }
}
