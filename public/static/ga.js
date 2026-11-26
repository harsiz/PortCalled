// only loaded when GA_ID is set in wrangler vars. off by default
window.dataLayer = window.dataLayer || []
function gtag() {
  window.dataLayer.push(arguments)
}
gtag('js', new Date())
gtag('config', document.currentScript.dataset.id)
