package com.prajwal.spendtrackpro

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.pdf.PdfRenderer
import android.media.ExifInterface
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.encryption.InvalidPasswordException
import com.tom_roush.pdfbox.text.PDFTextStripper
import com.tom_roush.pdfbox.text.TextPosition
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * Deterministic, 100% on-device extractor for PhonePe & Google Pay statements and screenshots.
 *
 * Strict Dual Pipeline:
 *  - Digital PDFs: Native PDFBox-Android text & (x, y) coordinate extraction FIRST.
 *    Reads exact embedded Unicode (including ₹ U+20B9) across all subsetted fonts with ZERO OCR.
 *  - Scanned / Image-Only PDFs & Screenshots: Only falls back to PdfRenderer + bundled ML Kit OCR
 *    when a PDF has no embedded text layer, or when the input is an image (PNG/JPG/WEBP).
 *    Samples RGB ink color on right-column amounts (green = Credit) and flags ambiguous leading
 *    7/2 OCR rupee-glyph collisions with [AMBIG_RUPEE_OCR].
 */
object StatementExtractor {

    private const val MAX_PDF_PAGES = 150
    private const val MAX_IMAGE_DIM = 2800
    private const val GREEN_TAG = " [GREEN_AMT]"
    private const val AMBIG_RUPEE_TAG = " [AMBIG_RUPEE_OCR]"

    @Volatile
    private var pdfBoxReady = false

    private fun ensurePdfBox(context: Context) {
        if (!pdfBoxReady) {
            synchronized(this) {
                if (!pdfBoxReady) {
                    PDFBoxResourceLoader.init(context.applicationContext)
                    pdfBoxReady = true
                }
            }
        }
    }

    fun extractAll(context: Context, uris: List<Uri>): JSONObject {
        ensurePdfBox(context)
        val result = JSONObject()
        val filesArr = JSONArray()
        var recognizer: com.google.mlkit.vision.text.TextRecognizer? = null

        try {
            for (uri in uris) {
                val getRecognizer = {
                    if (recognizer == null) {
                        recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
                    }
                    recognizer!!
                }
                filesArr.put(processSingleUri(context, uri, getRecognizer))
            }
        } finally {
            try { recognizer?.close() } catch (_: Exception) {}
        }

        result.put("files", filesArr)
        return result
    }

    private fun processSingleUri(
        context: Context,
        uri: Uri,
        getRecognizer: () -> com.google.mlkit.vision.text.TextRecognizer
    ): JSONObject {
        val name = queryDisplayName(context, uri) ?: "statement"
        val mime = context.contentResolver.getType(uri)?.lowercase() ?: ""
        val isPdf = mime == "application/pdf" || name.lowercase().endsWith(".pdf")
        val isText = mime.startsWith("text/") || name.lowercase().endsWith(".txt") || name.lowercase().endsWith(".csv")

        val obj = JSONObject()
        obj.put("name", name)

        return try {
            when {
                isText -> {
                    val raw = context.contentResolver.openInputStream(uri)?.use {
                        it.bufferedReader(Charsets.UTF_8).readText()
                    } ?: ""
                    val lines = raw.split(Regex("\\r?\\n")).map { it.trim() }.filter { it.isNotEmpty() }
                    obj.put("kind", "text")
                    obj.put("method", "plain-text")
                    obj.put("pages", 1)
                    obj.put("charCount", raw.length)
                    obj.put("lines", JSONArray(lines))
                    obj.put("rawText", raw)
                }
                isPdf -> processPdf(context, uri, getRecognizer, obj)
                else -> processImage(context, uri, getRecognizer(), obj)
            }
        } catch (se: SecurityException) {
            obj.put("kind", if (isPdf) "pdf" else "image")
            obj.put("error", "This file is password-protected. Please remove the PDF password or upload screenshots instead.")
        } catch (e: Exception) {
            obj.put("kind", if (isPdf) "pdf" else "image")
            obj.put("error", e.message ?: "Could not read this file.")
        }
    }

    private fun processImage(
        context: Context,
        uri: Uri,
        recognizer: com.google.mlkit.vision.text.TextRecognizer,
        obj: JSONObject
    ): JSONObject {
        val bmp = decodeScaledBitmap(context, uri)
            ?: throw IllegalStateException("Could not decode image screenshot.")
        try {
            val lines = runOcrSortedLines(bmp, recognizer)
            val joined = lines.joinToString("\n")
            obj.put("kind", "image")
            obj.put("method", "image-ocr")
            obj.put("pages", 1)
            obj.put("charCount", joined.length)
            obj.put("lines", JSONArray(lines))
            obj.put("rawText", joined)
        } finally {
            bmp.recycle()
        }
        return obj
    }

    private fun processPdf(
        context: Context,
        uri: Uri,
        getRecognizer: () -> com.google.mlkit.vision.text.TextRecognizer,
        obj: JSONObject
    ): JSONObject {
        val tempFile = File(context.cacheDir, "stmt_${System.nanoTime()}.pdf")
        context.contentResolver.openInputStream(uri)?.use { input ->
            FileOutputStream(tempFile).use { output -> input.copyTo(output) }
        } ?: throw IllegalStateException("Unable to open PDF stream.")

        try {
            // Engine A: Native PDFBox-Android embedded text + (x, y) coordinate extraction (NO OCR!)
            val pdfBoxResult = extractWithPdfBox(tempFile)
            val alnumCount = pdfBoxResult.lines.joinToString(" ").count { it.isLetterOrDigit() }

            if (pdfBoxResult.lines.isNotEmpty() && alnumCount >= 40) {
                val joined = pdfBoxResult.lines.joinToString("\n")
                obj.put("kind", "pdf")
                obj.put("method", "pdf-text")
                obj.put("pages", max(1, pdfBoxResult.pageCount))
                obj.put("charCount", joined.length)
                obj.put("lines", JSONArray(pdfBoxResult.lines))
                obj.put("rawText", joined)
                return obj
            }

            // Engine B: Scanned / image-only PDF fallback (PdfRenderer + bundled ML Kit OCR)
            val recognizer = getRecognizer()
            val allLines = mutableListOf<String>()
            var renderedPages = 0
            ParcelFileDescriptor.open(tempFile, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
                val renderer = PdfRenderer(pfd)
                try {
                    val totalPages = min(renderer.pageCount, MAX_PDF_PAGES)
                    for (i in 0 until totalPages) {
                        val page = renderer.openPage(i)
                        try {
                            val maxSide = max(page.width, page.height).toFloat().coerceAtLeast(1f)
                            val scale = min(2.8f, MAX_IMAGE_DIM.toFloat() / maxSide)
                            val w = max(1, (page.width * scale).toInt())
                            val h = max(1, (page.height * scale).toInt())
                            val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                            Canvas(bitmap).drawColor(Color.WHITE)
                            page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                            try {
                                val pageLines = runOcrSortedLines(bitmap, recognizer)
                                if (pageLines.isNotEmpty()) {
                                    allLines.add("--- PAGE ${i + 1} ---")
                                    allLines.addAll(pageLines)
                                }
                            } finally {
                                bitmap.recycle()
                            }
                            renderedPages++
                        } finally {
                            page.close()
                        }
                    }
                } finally {
                    renderer.close()
                }
            }

            val joined = allLines.joinToString("\n")
            obj.put("kind", "pdf")
            obj.put("method", "pdf-ocr")
            obj.put("pages", max(1, renderedPages))
            obj.put("charCount", joined.length)
            obj.put("lines", JSONArray(allLines))
            obj.put("rawText", joined)
            return obj
        } finally {
            try { tempFile.delete() } catch (_: Exception) {}
        }
    }

    private data class PdfBoxExtraction(val pageCount: Int, val lines: List<String>)
    private data class PositionedWord(val x: Float, val right: Float, val y: Float, val h: Float, val text: String)

    /**
     * Extracts exact embedded Unicode text (including ₹ U+20B9) with (x, y) coordinates from digital PDFs
     * via PDFBox-Android, clustering words into visually aligned rows and pipe-separated columns.
     */
    private fun extractWithPdfBox(file: File): PdfBoxExtraction {
        val doc = try {
            PDDocument.load(file)
        } catch (ipe: InvalidPasswordException) {
            throw SecurityException("Encrypted PDF", ipe)
        }

        doc.use { pd ->
            if (pd.isEncrypted) {
                throw SecurityException("Encrypted PDF")
            }
            val totalPages = min(pd.numberOfPages, MAX_PDF_PAGES)
            val allLines = mutableListOf<String>()

            for (pageNum in 1..totalPages) {
                val words = mutableListOf<PositionedWord>()
                val stripper = object : PDFTextStripper() {
                    override fun writeString(text: String, textPositions: MutableList<TextPosition>) {
                        if (textPositions.isEmpty()) return
                        val clean = text
                            .replace('\u00A0', ' ')
                            .replace(Regex("[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F]"), "")
                            .trim()
                        if (clean.isEmpty()) return
                        val first = textPositions.first()
                        val last = textPositions.last()
                        val left = first.xDirAdj
                        val right = last.xDirAdj + last.widthDirAdj
                        val y = first.yDirAdj
                        val h = max(4f, first.heightDir)
                        words.add(PositionedWord(left, max(left, right), y, h, clean))
                    }
                }
                stripper.sortByPosition = true
                stripper.startPage = pageNum
                stripper.endPage = pageNum
                stripper.getText(pd)

                if (words.isEmpty()) continue
                allLines.add("--- PAGE $pageNum ---")

                val heights = words.map { it.h }.sorted()
                val medianH = heights[heights.size / 2]
                val yTol = max(3.2f, medianH * 0.48f)

                words.sortWith(compareBy<PositionedWord> { it.y }.thenBy { it.x })
                val rows = mutableListOf<MutableList<PositionedWord>>()
                for (w in words) {
                    val lastRow = rows.lastOrNull()
                    if (lastRow != null) {
                        val rowY = lastRow.map { it.y }.average().toFloat()
                        if (abs(w.y - rowY) <= yTol) {
                            lastRow.add(w)
                            continue
                        }
                    }
                    rows.add(mutableListOf(w))
                }

                for (row in rows) {
                    row.sortBy { it.x }
                    val sb = StringBuilder()
                    for (i in row.indices) {
                        val w = row[i]
                        if (i > 0) {
                            val gap = w.x - row[i - 1].right
                            when {
                                gap > max(18f, medianH * 1.9f) -> sb.append("  |  ")
                                gap > 1.2f && !sb.endsWith(" ") && !w.text.startsWith(" ") -> sb.append(" ")
                            }
                        }
                        sb.append(w.text)
                    }
                    val lineStr = sb.toString().replace(Regex(" {2,}(?!\\|)"), " ").trim()
                    if (lineStr.isNotEmpty()) allLines.add(lineStr)
                }
            }
            return PdfBoxExtraction(totalPages, allLines)
        }
    }

    /**
     * On-device ML Kit OCR fallback (used ONLY for screenshots and scanned image-only PDFs).
     * Groups lines into visually aligned horizontal rows, detects green credit ink ([GREEN_AMT]),
     * and flags suspicious leading 7/2 rupee-glyph OCR collisions ([AMBIG_RUPEE_OCR]).
     */
    private fun runOcrSortedLines(
        bitmap: Bitmap,
        recognizer: com.google.mlkit.vision.text.TextRecognizer
    ): List<String> {
        val image = InputImage.fromBitmap(bitmap, 0)
        val visionText: Text = Tasks.await(recognizer.process(image))

        data class BoxLine(
            val text: String,
            val left: Int,
            val right: Int,
            val top: Int,
            val bottom: Int,
            val centerY: Float,
            val height: Float
        )

        val collected = mutableListOf<BoxLine>()
        for (block in visionText.textBlocks) {
            for (line in block.lines) {
                val txt = line.text.trim()
                val box = line.boundingBox ?: continue
                if (txt.isEmpty()) continue
                val h = max(1f, (box.bottom - box.top).toFloat())
                collected.add(BoxLine(txt, box.left, box.right, box.top, box.bottom, (box.top + box.bottom) / 2f, h))
            }
        }
        if (collected.isEmpty()) return emptyList()

        val heights = collected.map { it.height }.sorted()
        val medianH = heights[heights.size / 2]
        val yTolerance = max(8f, medianH * 0.54f)

        collected.sortBy { it.centerY }
        val rows = mutableListOf<MutableList<BoxLine>>()
        for (item in collected) {
            val targetRow = rows.lastOrNull()
            if (targetRow != null) {
                val rowY = targetRow.map { it.centerY }.average().toFloat()
                if (abs(item.centerY - rowY) <= yTolerance) {
                    targetRow.add(item)
                    continue
                }
            }
            rows.add(mutableListOf(item))
        }

        val amountLookRe = Regex("^[+\\-−]?\\s*(?:₹|Rs\\.?|INR|[€£¥?rRtF])?\\s*\\d[\\d,]*(?:\\.\\d{1,2})?\\s*$", RegexOption.IGNORE_CASE)
        val bareLead72Re = Regex("^[+\\-−]?\\s*[27]\\d[\\d,]*(?:\\.\\d{1,2})?\\s*$")
        val rightEdgeThreshold = (bitmap.width * 0.65f).toInt()

        val out = mutableListOf<String>()
        for (row in rows) {
            row.sortBy { it.left }
            val sb = StringBuilder()
            for (i in row.indices) {
                val item = row[i]
                val trimmed = item.text.trim()
                if (i > 0) {
                    val gap = item.left - row[i - 1].right
                    sb.append(if (gap > medianH * 1.28f) "  |  " else " ")
                }
                val isRightAmount = item.left >= rightEdgeThreshold && amountLookRe.matches(trimmed)
                val isGreenInk = isRightAmount && isBoxTextGreen(bitmap, item.left, item.top, item.right, item.bottom)
                val isAmbigRupee = isRightAmount && !trimmed.contains("₹") && bareLead72Re.matches(trimmed)
                sb.append(trimmed)
                if (isGreenInk) sb.append(GREEN_TAG)
                if (isAmbigRupee) sb.append(AMBIG_RUPEE_TAG)
            }
            val clean = sb.toString().trim()
            if (clean.isNotEmpty()) out.add(clean)
        }
        return out
    }

    private fun isBoxTextGreen(bmp: Bitmap, left: Int, top: Int, right: Int, bottom: Int): Boolean {
        return try {
            val l = max(0, left - 2)
            val t = max(0, top - 2)
            val r = min(bmp.width - 1, right + 2)
            val b = min(bmp.height - 1, bottom + 2)
            if (r - l < 4 || b - t < 4) return false

            val cornerColors = listOf(
                bmp.getPixel(l, t), bmp.getPixel(r, t),
                bmp.getPixel(l, b), bmp.getPixel(r, b)
            )
            val bgLum = cornerColors.map { px ->
                Color.red(px) * 0.299 + Color.green(px) * 0.587 + Color.blue(px) * 0.114
            }.average()

            var greenInk = 0
            var totalInk = 0
            val stepX = max(1, (r - l) / 28)
            val stepY = max(1, (b - t) / 14)
            var y = t
            while (y <= b) {
                var x = l
                while (x <= r) {
                    val px = bmp.getPixel(x, y)
                    val rr = Color.red(px)
                    val gg = Color.green(px)
                    val bb = Color.blue(px)
                    val lum = rr * 0.299 + gg * 0.587 + bb * 0.114
                    if (abs(lum - bgLum) >= 34.0) {
                        totalInk++
                        if (gg >= 68 && (gg - rr) >= 22 && (gg - bb) >= 16) {
                            greenInk++
                        }
                    }
                    x += stepX
                }
                y += stepY
            }
            totalInk >= 6 && (greenInk.toFloat() / totalInk.toFloat()) >= 0.30f
        } catch (_: Exception) {
            false
        }
    }

    private fun decodeScaledBitmap(context: Context, uri: Uri): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        context.contentResolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, bounds)
        }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

        var sample = 1
        while (max(bounds.outWidth / sample, bounds.outHeight / sample) > MAX_IMAGE_DIM) {
            sample *= 2
        }
        val opts = BitmapFactory.Options().apply {
            inSampleSize = sample
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        val raw = context.contentResolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, opts)
        } ?: return null

        val rotation = try {
            context.contentResolver.openInputStream(uri)?.use { input ->
                val exif = ExifInterface(input)
                when (exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
                    ExifInterface.ORIENTATION_ROTATE_90 -> 90f
                    ExifInterface.ORIENTATION_ROTATE_180 -> 180f
                    ExifInterface.ORIENTATION_ROTATE_270 -> 270f
                    else -> 0f
                }
            } ?: 0f
        } catch (_: Exception) {
            0f
        }

        if (rotation == 0f) return raw
        val matrix = Matrix().apply { postRotate(rotation) }
        val rotated = Bitmap.createBitmap(raw, 0, 0, raw.width, raw.height, matrix, true)
        if (rotated != raw) raw.recycle()
        return rotated
    }

    private fun queryDisplayName(context: Context, uri: Uri): String? {
        return try {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) c.getString(0) else null
            }
        } catch (_: Exception) {
            uri.lastPathSegment
        }
    }
}
