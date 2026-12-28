/**
 * Prints a PDF from a blob using a hidden iframe, falling back to a new tab if blocked.
 */
export async function printPdfBlob(blob: Blob, _filename = "document.pdf"): Promise<void> {
  const pdfUrl = URL.createObjectURL(blob)

  const iframe = document.createElement("iframe")
  iframe.style.position = "fixed"
  iframe.style.width = "0"
  iframe.style.height = "0"
  iframe.style.border = "none"
  iframe.src = `${pdfUrl}#toolbar=0&navpanes=0`

  document.body.appendChild(iframe)

  iframe.onload = () => {
    try {
      iframe.contentWindow?.focus()
      iframe.contentWindow?.print()
      setTimeout(() => {
        if (iframe.parentNode) {
          document.body.removeChild(iframe)
        }
        URL.revokeObjectURL(pdfUrl)
      }, 5000)
    } catch (err) {
      console.error("Iframe print error:", err)
      window.open(pdfUrl, "_blank")
    }
  }
}
