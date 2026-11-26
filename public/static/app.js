// tiny bits of client js. the site works without it, this just adds the payout preview + countdown
;(() => {
  // same lmsr math as src/amm.ts, keep them in sync
  function lse(q, b) {
    let m = -Infinity
    for (const x of q) m = Math.max(m, x / b)
    let s = 0
    for (const x of q) s += Math.exp(x / b - m)
    return { m, s }
  }
  function sharesFor(q, b, i, amt) {
    if (!(amt > 0)) return 0
    const { m, s } = lse(q, b)
    const ei = Math.exp(q[i] / b - m)
    return b * (m + Math.log(s * Math.expm1(amt / b) + ei)) - q[i]
  }

  const form = document.getElementById('trade')
  if (form) {
    const q = JSON.parse(form.dataset.q || '[]')
    const b = Number(form.dataset.b)
    const sel = form.querySelector('select[name=outcome]')
    const amt = form.querySelector('input[name=amount]')
    const out = document.getElementById('payout')
    const max = Number(amt.max) || 0
    const upd = () => {
      const i = Number(sel.selectedOptions[0]?.dataset.i || 0)
      const n = Math.min(Math.floor(Number(amt.value) || 0), max)
      out.textContent = Math.floor(sharesFor(q, b, i, n)).toLocaleString('en-US')
    }
    sel.addEventListener('change', upd)
    amt.addEventListener('input', upd)
    form.querySelectorAll('[data-add]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const v = btn.dataset.add
        amt.value = v === 'max' ? max : Math.min(max, (Number(amt.value) || 0) + Number(v))
        upd()
      }),
    )
    document.querySelectorAll('[data-pick]').forEach((btn) =>
      btn.addEventListener('click', () => {
        sel.value = btn.dataset.pick
        upd()
        amt.focus()
        form.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }),
    )
    upd()
  }

  const cd = document.querySelector('[data-closes]')
  if (cd) {
    const end = Number(cd.dataset.closes)
    const nums = cd.querySelectorAll('.pc-cd-n')
    const tick = () => {
      const left = Math.max(0, end - Date.now())
      const vals = [
        Math.floor(left / 864e5),
        Math.floor((left % 864e5) / 36e5),
        Math.floor((left % 36e5) / 6e4),
      ]
      nums.forEach((n, i) => (n.textContent = String(vals[i]).padStart(2, '0')))
    }
    setInterval(tick, 15000)
  }

  document.querySelectorAll('[data-like]').forEach((btn) =>
    btn.addEventListener('click', async (e) => {
      e.preventDefault()
      btn.disabled = true
      try {
        const res = await fetch(`/comments/${btn.dataset.like}/like`, {
          method: 'POST',
          headers: { 'x-csrf': window.pc.csrf },
        })
        if (res.ok) {
          const j = await res.json()
          btn.querySelector('span').textContent = j.likes
          btn.classList.toggle('pc-liked', j.liked)
          btn.setAttribute('aria-pressed', String(j.liked))
        }
      } finally {
        btn.disabled = false
      }
    }),
  )

  const ta = document.querySelector('#cform textarea')
  const cnt = document.getElementById('ccount')
  if (ta && cnt)
    ta.addEventListener('input', () => (cnt.textContent = `${[...ta.value].length}/${ta.maxLength}`))

  document.querySelectorAll('form[data-confirm]').forEach((f) =>
    f.addEventListener('submit', (e) => {
      if (!confirm(f.dataset.confirm)) e.preventDefault()
    }),
  )
})()
