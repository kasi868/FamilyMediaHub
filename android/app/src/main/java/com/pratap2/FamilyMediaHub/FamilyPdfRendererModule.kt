package com.pratap2.FamilyMediaHub

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File
import java.io.FileOutputStream
import kotlin.math.min

class FamilyPdfRendererModule(
  private val reactContext: ReactApplicationContext
) : ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "FamilyPdfRenderer"

  @ReactMethod
  fun render(uriString: String, outputName: String, promise: Promise) {
    var descriptor: ParcelFileDescriptor? = null
    var renderer: PdfRenderer? = null

    try {
      descriptor = openDescriptor(uriString)
      if (descriptor == null) {
        promise.reject("PDF_OPEN_FAILED", "Unable to open PDF file.")
        return
      }

      renderer = PdfRenderer(descriptor)
      val outputDir = File(reactContext.cacheDir, "pdf-rendered-pages")
      if (!outputDir.exists()) {
        outputDir.mkdirs()
      }

      val safeName = outputName
        .replace(Regex("[^a-zA-Z0-9._-]+"), "_")
        .takeLast(80)
        .ifBlank { "document" }
      val pageUris = Arguments.createArray()
      val pageCount = renderer.pageCount
      val cachedPageFiles = (0 until pageCount).map { pageIndex ->
        File(outputDir, "${safeName}_$pageIndex.png")
      }

      if (cachedPageFiles.all { it.exists() && it.length() > 0L }) {
        cachedPageFiles.forEach { outputFile ->
          pageUris.pushString(Uri.fromFile(outputFile).toString())
        }
        promise.resolve(pageUris)
        return
      }

      for (pageIndex in 0 until pageCount) {
        val page = renderer.openPage(pageIndex)
        val scale = min(2.0f, 1400f / page.width.toFloat()).coerceAtLeast(1.0f)
        val width = (page.width * scale).toInt()
        val height = (page.height * scale).toInt()
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        bitmap.eraseColor(Color.WHITE)

        page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)

        val outputFile = cachedPageFiles[pageIndex]
        FileOutputStream(outputFile).use { stream ->
          bitmap.compress(Bitmap.CompressFormat.PNG, 100, stream)
        }

        bitmap.recycle()
        page.close()
        pageUris.pushString(Uri.fromFile(outputFile).toString())
      }

      promise.resolve(pageUris)
    } catch (error: Exception) {
      promise.reject("PDF_RENDER_FAILED", error.message ?: "Unable to render PDF.", error)
    } finally {
      renderer?.close()
      descriptor?.close()
    }
  }

  private fun openDescriptor(uriString: String): ParcelFileDescriptor? {
    val uri = Uri.parse(uriString)

    return when (uri.scheme) {
      "content" -> reactContext.contentResolver.openFileDescriptor(uri, "r")
      "file" -> ParcelFileDescriptor.open(File(uri.path ?: ""), ParcelFileDescriptor.MODE_READ_ONLY)
      null, "" -> ParcelFileDescriptor.open(File(uriString), ParcelFileDescriptor.MODE_READ_ONLY)
      else -> null
    }
  }
}
