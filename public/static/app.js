// tiny bits of client js, the site works without it for the most part
;(() => {
  const csrf = document.body.dataset.csrf || ''
  window.pc = { csrf }
})()
