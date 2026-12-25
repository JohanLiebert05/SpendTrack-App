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
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.util.zip.InflaterInputStream
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * Deterministic, 100% on-device extractor for PhonePe & Google Pay screenshots and PDF statements.
 *
 * Strategy:
 *  - PDFs: 1) Exact vector text + FlateDecode + ToUnicode CMap extraction (instant, zero OCR typos).
 *          2) Automatic fallback to high-res PdfRenderer + bundled ML Kit OCR when a PDF is scanned,
 *             image-only, or yields sparse/garbled text.
 *  - Images (PNG/JPG/WEBP): Bundled ML Kit OCR with row-clustered, left-to-right column sorting
 *    preserving exact verbatim lines for zero-hallucination auditability.
 */
object StatementExtractor {

    private const val MAX_PDF_PAGES = 150
    private const val MAX_IMAGE_DIM = 2800
    private const val GREEN_TAG = " [GREEN_AMT]"

    fun extractAll(context: Context, uris: List<Uri>): JSONObject {
        val result = JSONObject()
        val filesArr = JSONArray()
        val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)

        try {
            for (uri in uris) {
                filesArr.put(processSingleUri(context, uri, recognizer))
            }
        } finally {
            try { recognizer.close() } catch (_: Exception) {}
        }

        result.put("files", filesArr)
        return result
    }

    private fun processSingleUri(
        context: Context,
        uri: Uri,
        recognizer: com.google.mlkit.vision.text.TextRecognizer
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
                isPdf -> processPdf(context, uri, name, recognizer, obj)
                else -> processImage(context, uri, recognizer, obj)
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
        name: String,
        recognizer: com.google.mlkit.vision.text.TextRecognizer,
        obj: JSONObject
    ): JSONObject {
        // Copy PDF to a private cache file so both vector extractor and PdfRenderer can read it reliably
        val tempFile = File(context.cacheDir, "stmt_${System.nanoTime()}.pdf")
        context.contentResolver.openInputStream(uri)?.use { input ->
            FileOutputStream(tempFile).use { output -> input.copyTo(output) }
        } ?: throw IllegalStateException("Unable to open PDF stream.")

        try {
            val bytes = tempFile.readBytes()
            val header = String(bytes, 0, min(bytes.size, 1024), Charsets.ISO_8859_1)
            if (!header.contains("%PDF")) {
                throw IllegalStateException("The selected file is not a valid PDF document.")
            }

            // Detect encrypted PDF (/Encrypt dictionary)
            val bodySample = String(bytes, Charsets.ISO_8859_1)
            if (Regex("/Encrypt\\s+\\d+\\s+\\d+\\s+R|/Encrypt\\s*<<").containsMatchIn(bodySample)) {
                throw SecurityException("Encrypted PDF")
            }

            // Engine A: Exact vector PDF text extraction (coordinate-sorted per stream)
            val vectorLines = extractPdfVectorText(bytes)
            val pageCount = countPdfPagesSafe(tempFile)
            val vectorScore = scoreStatementQuality(vectorLines, pageCount)

            // Accept Engine A immediately only when it clearly has complete dates, amounts, and transaction cues
            if (vectorScore.isStrong) {
                val joined = vectorLines.joinToString("\n")
                obj.put("kind", "pdf")
                obj.put("method", "pdf-text")
                obj.put("pages", max(1, pageCount))
                obj.put("charCount", joined.length)
                obj.put("lines", JSONArray(vectorLines))
                obj.put("rawText", joined)
                return obj
            }

            // Engine B: High-res Android PdfRenderer + bundled ML Kit OCR with RGB green/dark ink detection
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

            // Compare Engine A vs Engine B deterministically — never return an inferior partial extraction!
            val ocrScore = scoreStatementQuality(allLines, renderedPages)
            val useVector = vectorScore.total > ocrScore.total && vectorScore.txCueCount >= 1 && vectorScore.amountCount >= 1
            val chosenLines = if (useVector) vectorLines else allLines
            val chosenMethod = if (useVector) "pdf-text" else "pdf-ocr"
            val chosenPages = max(1, if (useVector) pageCount else renderedPages)

            val joined = chosenLines.joinToString("\n")
            obj.put("kind", "pdf")
            obj.put("method", chosenMethod)
            obj.put("pages", chosenPages)
            obj.put("charCount", joined.length)
            obj.put("lines", JSONArray(chosenLines))
            obj.put("rawText", joined)
            return obj
        } finally {
            try { tempFile.delete() } catch (_: Exception) {}
        }
    }

    private fun countPdfPagesSafe(file: File): Int {
        return try {
            ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
                PdfRenderer(pfd).use { it.pageCount }
            }
        } catch (_: Exception) {
            1
        }
    }

    private data class QualityScore(
        val dateCount: Int,
        val amountCount: Int,
        val txCueCount: Int,
        val rupeeSymbolCount: Int,
        val isStrong: Boolean,
        val total: Int
    )

    /**
     * Evaluates whether extracted PDF text looks complete and unscrambled enough to skip OCR fallback.
     * Prevents partial vector extractions (e.g., missing ₹ symbols, dropped columns, or custom font CMaps)
     * from silently skipping high-res ML Kit OCR.
     */
    private fun scoreStatementQuality(lines: List<String>, pageCount: Int): QualityScore {
        if (lines.isEmpty()) return QualityScore(0, 0, 0, 0, false, 0)
        val joined = lines.joinToString("\n")
        val dateRe = Regex("\\b(?:\\d{1,2}\\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\\.?\\s+\\d{1,2}|\\d{1,2}[/-]\\d{1,2}[/-]20\\d{2})", RegexOption.IGNORE_CASE)
        val amountRe = Regex("(?:₹|Rs\\.?|INR)\\s*\\d[\\d,]*(?:\\.\\d{1,2})?", RegexOption.IGNORE_CASE)
        val bareRightColNumRe = Regex("\\|\\s*[+\\-]?\\s*(?:[₹?rRtF€£¥]\\s*)?\\d{1,3}(?:,\\d{2,3})*(?:\\.\\d{1,2})?\\s*$", RegexOption.MULTILINE)
        val txCueRe = Regex("\\b(?:paid to|received from|sent to|utr\\s*no|upi\\s*transaction\\s*id|debit|credit)\\b", RegexOption.IGNORE_CASE)

        val dateCount = dateRe.findAll(joined).count()
        val rupeeCount = amountRe.findAll(joined).count()
        val bareAmtCount = bareRightColNumRe.findAll(joined).count()
        val amountCount = max(rupeeCount, bareAmtCount)
        val txCueCount = txCueRe.findAll(joined).count()

        val pages = max(1, pageCount)
        val expectedMin = if (pages >= 2) max(2, pages) else 1
        // Strong vector text must have readable currency symbols (not stripped fonts), enough dates & tx cues per page
        val isStrong = lines.size >= 6 &&
            txCueCount >= expectedMin &&
            dateCount >= expectedMin &&
            rupeeCount >= expectedMin &&
            (rupeeCount * 10 >= dateCount * 4) // at least 40% as many explicit ₹ amounts as dates

        val total = rupeeCount * 6 + bareAmtCount * 3 + txCueCount * 2 + dateCount * 2
        return QualityScore(dateCount, amountCount, txCueCount, rupeeCount, isStrong, total)
    }

    /**
     * Runs on-device ML Kit OCR, groups lines into visually aligned horizontal rows with left-to-right
     * column separation, AND samples RGB pixel ink colors on rightmost-column amount boxes so Google Pay
     * green credit amounts carry an exact, deterministic `[GREEN_AMT]` visual proof marker.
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
        val rightEdgeThreshold = (bitmap.width * 0.66f).toInt()

        val out = mutableListOf<String>()
        for (row in rows) {
            row.sortBy { it.left }
            val sb = StringBuilder()
            for (i in row.indices) {
                val item = row[i]
                if (i > 0) {
                    val gap = item.left - row[i - 1].right
                    sb.append(if (gap > medianH * 1.28f) "  |  " else " ")
                }
                val isRightAmount = item.left >= rightEdgeThreshold && amountLookRe.matches(item.text.trim())
                val isGreenInk = isRightAmount && isBoxTextGreen(bitmap, item.left, item.top, item.right, item.bottom)
                sb.append(item.text)
                if (isGreenInk) sb.append(GREEN_TAG)
            }
            val clean = sb.toString().trim()
            if (clean.isNotEmpty()) out.add(clean)
        }
        return out
    }

    /**
     * Deterministically checks whether text ink inside an OCR bounding box is painted green
     * (used by Google Pay PDFs & screenshots to distinguish Credits / Received from Debits / Paid).
     * Samples pixels against the box's own border background luminance so it works on light & dark screens.
     */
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
                    // Pixel qualifies as text ink if sufficiently distinct from local background
                    if (abs(lum - bgLum) >= 34.0) {
                        totalInk++
                        // Google Pay light green (#137333/#188038/#1e8e3e) and dark green (#34d399/#81c995)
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

    /**
     * Zero-dependency PDF vector text extractor handling uncompressed & FlateDecode streams,
     * ToUnicode CMaps (for subsetted fonts used by PhonePe / GPay PDF generators), and Tj/TJ operators.
     */
    private fun extractPdfVectorText(bytes: ByteArray): List<String> {
        val rawLatin = String(bytes, Charsets.ISO_8859_1)
        val streams = mutableListOf<String>()

        var searchIdx = 0
        val streamMarker = "stream"
        val endStreamMarker = "endstream"
        while (searchIdx < rawLatin.length) {
            val sStart = rawLatin.indexOf(streamMarker, searchIdx)
            if (sStart == -1) break
            // Avoid matching "endstream"
            if (sStart >= 3 && rawLatin.substring(sStart - 3, sStart) == "end") {
                searchIdx = sStart + streamMarker.length
                continue
            }
            var dataStart = sStart + streamMarker.length
            if (dataStart < rawLatin.length && rawLatin[dataStart] == '\r') dataStart++
            if (dataStart < rawLatin.length && rawLatin[dataStart] == '\n') dataStart++

            val sEnd = rawLatin.indexOf(endStreamMarker, dataStart)
            if (sEnd == -1) break
            var dataEnd = sEnd
            if (dataEnd > dataStart && rawLatin[dataEnd - 1] == '\n') dataEnd--
            if (dataEnd > dataStart && rawLatin[dataEnd - 1] == '\r') dataEnd--

            val dictWindow = rawLatin.substring(max(0, sStart - 260), sStart)
            val slice = bytes.copyOfRange(dataStart, max(dataStart, dataEnd))
            val decodedBytes = if (dictWindow.contains("/FlateDecode")) {
                inflateQuietly(slice) ?: slice
            } else {
                slice
            }
            streams.add(String(decodedBytes, Charsets.ISO_8859_1))
            searchIdx = sEnd + endStreamMarker.length
        }

        // Build merged ToUnicode CMap if present
        val unicodeMap = mutableMapOf<Int, String>()
        for (st in streams) {
            if (st.contains("beginbfchar") || st.contains("beginbfrange")) {
                parseToUnicodeCMap(st, unicodeMap)
            }
        }

        // Extract text chunks with (x, y) coordinates across ALL BT..ET blocks per stream
        // so multi-column PDFs (GPay / PhonePe) never scramble dates, descriptions, and amounts.
        data class PdfChunk(val x: Double, val y: Double, val text: String)
        val lines = mutableListOf<String>()
        val btRe = Regex("BT([\\s\\S]*?)ET")
        val opRe = Regex("(\\((?:\\\\.|[^\\\\)])*\\)|<[0-9A-Fa-f\\s]+>|\\[(?:\\((?:\\\\.|[^\\\\)])*\\)|<[0-9A-Fa-f\\s]+>|-?\\d+(?:\\.\\d+)?|\\s)*\\])\\s*(Tj|TJ|'|\\\")|(-?\\d+(?:\\.\\d+)?)\\s+(-?\\d+(?:\\.\\d+)?)\\s+(Td|TD)|-?\\d+(?:\\.\\d+)?\\s+-?\\d+(?:\\.\\d+)?\\s+-?\\d+(?:\\.\\d+)?\\s+-?\\d+(?:\\.\\d+)?\\s+(-?\\d+(?:\\.\\d+)?)\\s+(-?\\d+(?:\\.\\d+)?)\\s+Tm|T\\*|(-?\\d+(?:\\.\\d+)?)\\s+TL")

        for (st in streams) {
            if (!st.contains("BT") || !st.contains("ET")) continue
            val chunks = mutableListOf<PdfChunk>()
            var hasCoords = false
            for (btMatch in btRe.findAll(st)) {
                val block = btMatch.groupValues[1]
                var curX = 0.0
                var curY = 0.0
                var leading = 12.0
                for (op in opRe.findAll(block)) {
                    val operator = op.groupValues[2]
                    val moveOp = op.groupValues[5]
                    val tmX = op.groupValues[6]
                    val tmY = op.groupValues[7]
                    val tlVal = op.groupValues[8]
                    when {
                        tlVal.isNotEmpty() -> {
                            leading = tlVal.toDoubleOrNull() ?: 12.0
                        }
                        tmX.isNotEmpty() && tmY.isNotEmpty() -> {
                            curX = tmX.toDoubleOrNull() ?: curX
                            curY = tmY.toDoubleOrNull() ?: curY
                            hasCoords = true
                        }
                        moveOp.isNotEmpty() -> {
                            val dx = op.groupValues[3].toDoubleOrNull() ?: 0.0
                            val dy = op.groupValues[4].toDoubleOrNull() ?: 0.0
                            if (moveOp == "TD") leading = -dy
                            curX += dx
                            curY += dy
                            hasCoords = true
                        }
                        operator.isNotEmpty() -> {
                            if (operator == "'" || operator == "\"") curY -= leading
                            val text = decodePdfToken(op.groupValues[1], unicodeMap)
                                .replace(Regex("[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F]"), "")
                                .trim()
                            if (text.isNotEmpty()) {
                                chunks.add(PdfChunk(curX, curY, text))
                            }
                        }
                        else -> {
                            curY -= leading
                        }
                    }
                }
            }
            if (chunks.isEmpty()) continue
            if (hasCoords) {
                // PDF Y-axis points UP; sort descending by Y (top of page first), then ascending by X
                chunks.sortWith(compareByDescending<PdfChunk> { it.y }.thenBy { it.x })
                val rows = mutableListOf<MutableList<PdfChunk>>()
                for (ch in chunks) {
                    val lastRow = rows.lastOrNull()
                    if (lastRow != null && abs(ch.y - lastRow[0].y) <= 3.8) {
                        lastRow.add(ch)
                    } else {
                        rows.add(mutableListOf(ch))
                    }
                }
                for (r in rows) {
                    r.sortBy { it.x }
                    val sb = StringBuilder()
                    for (i in r.indices) {
                        if (i > 0) {
                            val dx = r[i].x - r[i - 1].x
                            val estWidth = r[i - 1].text.length * 4.2
                            sb.append(if (dx - estWidth > 16.0) "  |  " else " ")
                        }
                        sb.append(r[i].text)
                    }
                    flushLine(sb, lines)
                }
            } else {
                for (ch in chunks) lines.add(ch.text)
            }
        }
        return lines
    }

    private fun flushLine(sb: StringBuilder, lines: MutableList<String>) {
        val cleaned = sb.toString()
            .replace(Regex("[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F]"), "")
            .replace(Regex("\\s{2,}"), "  ")
            .trim()
        sb.setLength(0)
        if (cleaned.isNotEmpty()) lines.add(cleaned)
    }

    private fun inflateQuietly(data: ByteArray): ByteArray? {
        return try {
            InflaterInputStream(data.inputStream()).use { inf ->
                val out = ByteArrayOutputStream()
                val buf = ByteArray(4096)
                while (true) {
                    val n = inf.read(buf)
                    if (n <= 0) break
                    out.write(buf, 0, n)
                    if (out.size() > 8 * 1024 * 1024) break // 8 MB safety cap per stream
                }
                out.toByteArray()
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun parseToUnicodeCMap(cmap: String, out: MutableMap<Int, String>) {
        val bfCharRe = Regex("<([0-9A-Fa-f]+)>\\s*<([0-9A-Fa-f]+)>")
        val charBlocks = Regex("beginbfchar([\\s\\S]*?)endbfchar")
        for (cb in charBlocks.findAll(cmap)) {
            for (m in bfCharRe.findAll(cb.groupValues[1])) {
                val key = m.groupValues[1].toIntOrNull(16) ?: continue
                out[key] = hexToUtf16(m.groupValues[2])
            }
        }
        val bfRangeRe = Regex("<([0-9A-Fa-f]+)>\\s*<([0-9A-Fa-f]+)>\\s*<([0-9A-Fa-f]+)>")
        val rangeBlocks = Regex("beginbfrange([\\s\\S]*?)endbfrange")
        for (rb in rangeBlocks.findAll(cmap)) {
            for (m in bfRangeRe.findAll(rb.groupValues[1])) {
                val start = m.groupValues[1].toIntOrNull(16) ?: continue
                val end = m.groupValues[2].toIntOrNull(16) ?: continue
                var dst = m.groupValues[3].toIntOrNull(16) ?: continue
                if (end - start > 1024) continue
                for (code in start..end) {
                    out[code] = String(Character.toChars(dst))
                    dst++
                }
            }
        }
    }

    private fun hexToUtf16(hex: String): String {
        val clean = hex.replace(Regex("\\s+"), "")
        val sb = StringBuilder()
        var i = 0
        while (i + 4 <= clean.length) {
            val code = clean.substring(i, i + 4).toIntOrNull(16) ?: 0
            if (code in 0x20..0xFFFF) sb.append(code.toChar())
            i += 4
        }
        if (sb.isEmpty() && clean.length == 2) {
            val code = clean.toIntOrNull(16) ?: 0
            if (code in 0x20..0xFF) sb.append(code.toChar())
        }
        return sb.toString()
    }

    private fun decodePdfToken(token: String, cmap: Map<Int, String>): String {
        val t = token.trim()
        return when {
            t.startsWith("(") && t.endsWith(")") -> unescapePdfString(t.substring(1, t.length - 1))
            t.startsWith("<") && t.endsWith(">") -> decodePdfHex(t.substring(1, t.length - 1), cmap)
            t.startsWith("[") && t.endsWith("]") -> {
                val innerRe = Regex("\\((?:\\\\.|[^\\\\)])*\\)|<[0-9A-Fa-f\\s]+>|-?\\d+(?:\\.\\d+)?")
                val sb = StringBuilder()
                for (m in innerRe.findAll(t.substring(1, t.length - 1))) {
                    val v = m.value
                    when {
                        v.startsWith("(") -> sb.append(unescapePdfString(v.substring(1, v.length - 1)))
                        v.startsWith("<") -> sb.append(decodePdfHex(v.substring(1, v.length - 1), cmap))
                        else -> {
                            val kern = v.toDoubleOrNull() ?: 0.0
                            if (kern < -180.0 && sb.isNotEmpty() && !sb.endsWith(" ")) sb.append(" ")
                        }
                    }
                }
                sb.toString()
            }
            else -> ""
        }
    }

    private fun unescapePdfString(s: String): String {
        val sb = StringBuilder()
        var i = 0
        while (i < s.length) {
            val c = s[i]
            if (c == '\\' && i + 1 < s.length) {
                val next = s[i + 1]
                when (next) {
                    'n' -> sb.append('\n')
                    'r' -> sb.append('\r')
                    't' -> sb.append('\t')
                    'b' -> sb.append('\b')
                    'f' -> sb.append('\u000C')
                    '(', ')', '\\' -> sb.append(next)
                    in '0'..'7' -> {
                        var oct = ""
                        var j = i + 1
                        while (j < min(s.length, i + 4) && s[j] in '0'..'7') { oct += s[j]; j++ }
                        sb.append(oct.toInt(8).toChar())
                        i = j - 1
                    }
                    else -> sb.append(next)
                }
                i += 2
            } else {
                sb.append(c)
                i++
            }
        }
        return sb.toString()
    }

    private fun decodePdfHex(hex: String, cmap: Map<Int, String>): String {
        val clean = hex.replace(Regex("\\s+"), "")
        val sb = StringBuilder()
        if (cmap.isNotEmpty() && clean.length % 4 == 0) {
            var i = 0
            while (i + 4 <= clean.length) {
                val code = clean.substring(i, i + 4).toIntOrNull(16)
                if (code != null && cmap.containsKey(code)) {
                    sb.append(cmap[code])
                } else if (code != null && code in 0x20..0x7E) {
                    sb.append(code.toChar())
                }
                i += 4
            }
            return sb.toString()
        }
        var i = 0
        while (i + 2 <= clean.length) {
            val code = clean.substring(i, i + 2).toIntOrNull(16)
            if (code != null) {
                if (cmap.containsKey(code)) sb.append(cmap[code])
                else if (code in 0x20..0x7E) sb.append(code.toChar())
            }
            i += 2
        }
        return sb.toString()
    }
}
