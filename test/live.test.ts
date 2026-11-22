import { execFile, spawn } from 'node:child_process'
import { createServer, request } from 'node:http'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULTS } from '../src/policy.js'
import { findBrowser, PROFILE_FLAGS } from '../src/browser.js'

// A page that only exists after JS runs: autocomplete, then a fetch() send with no <form>.
const APP = `<!doctype html><title>Trip</title><body><div id="app"></div><script>
  const app = document.getElementById('app')
  app.innerHTML = '<h1>Plan a trip</h1><label for="city">City</label><input id="city"><ul id="sug" role="listbox"></ul>' +
    '<button id="send" disabled>Book</button><p id="out"></p><div style="display:none">hidden promo</div>'
  const city = document.getElementById('city'), sug = document.getElementById('sug'), send = document.getElementById('send')
  city.addEventListener('input', () => {
    sug.innerHTML = ''
    if (city.value.length < 2) return
    setTimeout(() => {
      for (const c of ['Delhi', 'Dehradun', 'Denver'].filter(c => c.toLowerCase().startsWith(city.value.toLowerCase()))) {
        const li = document.createElement('li'); li.setAttribute('role', 'option'); li.textContent = c
        li.onclick = () => { city.value = c; sug.innerHTML = ''; send.disabled = false }
        sug.appendChild(li)
      }
    }, 150)
  })
  send.onclick = async () => {
    const r = await fetch('/api/book', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ city: city.value }) })
    document.getElementById('out').textContent = (await r.json()).message
  }
</script></body>`

let base = ''
let booked = ''
let tooMany = 0
// How many times each /lag/ page was asked for: what a carried-on run must not repeat.
const lagHits: Record<string, number> = {}
const server = createServer((req, res) => {
  if (req.url === '/login') {
    res.setHeader('set-cookie', 'fast=1; Path=/')
    res.setHeader('content-type', 'text/html')
    return res.end('<p>logged in</p>')
  }
  if (req.url === '/whoami') {
    res.setHeader('content-type', 'text/html')
    return res.end(`<title>who</title><p>fast cookie: ${/fast=1/.test(req.headers.cookie ?? '') ? 'yes' : 'no'}</p>`)
  }
  if (req.url === '/controls') {
    res.setHeader('content-type', 'text/html')
    return res.end(`<!doctype html><title>controls</title>
      <label>Day <input type="date" id="d"></label> <label>At <input type="time" id="t"></label>
      <div id="ce" contenteditable="true">Click here and start typing...</div>
      <label>Volume <input type="range" id="r" min="0" max="100" value="1"></label>
      <select id="m" multiple aria-label="Fruit"><option>Apple</option><option>Banana</option><option>Orange</option></select>
      <div id="terms" style="height:60px;overflow-y:auto"><p style="height:400px">Terms text</p><span id="end">The end</span></div>
      <button id="ok" disabled>I accept</button>
      <script>const t = document.getElementById('terms'); t.addEventListener('scroll', () => { if (t.scrollHeight - t.scrollTop <= t.clientHeight + 5) document.getElementById('ok').disabled = false })</script>
      <div id="hov">Hover over me</div><p id="out"></p>
      <script>document.getElementById('hov').addEventListener('mouseenter', e => { e.target.textContent = 'Nice hovering!' })</script>`)
  }
  if (req.url === '/vp') {
    res.setHeader('content-type', 'text/html')
    return res.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>vp</title>
      <style>#narrow{display:none}@media (max-width:900px){#wide{display:none}#narrow{display:block}}</style>
      <p id="wide">wide layout</p><p id="narrow">narrow layout</p><p id="size"></p>
      <script>const show = () => { document.getElementById('size').textContent = 'inner ' + innerWidth + 'x' + innerHeight + ' touch ' + (navigator.maxTouchPoints > 0) }
      show(); addEventListener('resize', show)</script>`)
  }
  if (req.url === '/view') {
    res.setHeader('content-type', 'text/html')
    // A result list: each item is one row on screen whatever blocks it is built from.
    return res.end(`<meta charset="utf-8"><title>view</title>
      <ul><li><div><span>7:00 AM</span><div>–</div><span>9:10 AM</span></div><div>IndiGo</div><div>₹6,895</div></li>
      <li><div><span>4:15 AM</span><div>–</div><span>6:25 AM</span></div><div>SpiceJet</div><div>₹7,118</div></li></ul>
      <h2>Stacked</h2><p>first line</p><p>second line</p>
      <div aria-hidden="true"><p>BOM – DEL</p><button>ghost</button></div>
      <div inert><p>behind the dialog</p></div>
      <a href="/vote?id=1"></a> <a href="/about">About us</a> <a href="https://example.org/x">Elsewhere</a>
      <a href="/airport" aria-label="Chhatrapati Shivaji Maharaj International Airport Mumbai (BOM)"><span>Chhatrapati Shivaji Maharaj International Airport Mumbai</span><span>BOM</span> 15 km away</a>
      <button aria-label="From 6895 Indian rupees. Nonstop flight with IndiGo. Leaves Chhatrapati Shivaji Maharaj International Airport Mumbai at 7:00 AM and arrives at 9:10 AM">Select</button>`)
  }
  if (req.url === '/regions') {
    res.setHeader('content-type', 'text/html')
    return res.end(`<meta charset="utf-8"><title>regions</title>
      <nav aria-label="Main"><a href="/">Home</a> <a href="/about">About</a></nav>
      <search><input type="search" aria-label="Search flights"><button>Go</button></search>
      <main><h2>Results</h2><ul>${Array.from({ length: 12 }, (_, i) => `<li><div>Flight ${i}</div><div>₹${100 + i}</div></li>`).join('')}</ul></main>`)
  }
  if (req.url === '/data') {
    // A badge only some rows have, Indian digit grouping, 12-hour times across noon, and a real table.
    const flights = [['IndiGo', '₹9,500', '11:30 AM'], ['Air India', '₹12,300', '1:05 PM'], ['Vistara', '₹1,05,000', '9:15 AM'], ['Akasa', '₹980', '10:00 PM']]
    res.setHeader('content-type', 'text/html')
    return res.end(`<meta charset="utf-8"><title>data</title><main>
      <ul>${flights.map(([a, p, t], i) => `<li><div class="t">${t}</div>${i === 1 ? '<span class="badge">Best</span>' : ''}<div class="a">${a}</div><div class="p">${p}</div></li>`).join('')}</ul>
      <table><tr><th>Name</th><th>Size</th></tr><tr><td>a.txt</td><td>10 KB</td></tr><tr><td>b.txt</td><td>2 KB</td></tr></table></main>`)
  }
  if (req.url === '/cards') {
    // Cards with no list role, a per-item class, and a wrapper around their parts; beside them, a run of
    // paragraphs that repeats but has no parts.
    const items = [['Acer Aspire', '₹32,990'], ['HP 15', '₹55,989'], ['Lenovo IdeaPad', '₹1,05,000'], ['Dell 14', '₹41,500']]
    res.setHeader('content-type', 'text/html')
    return res.end(`<meta charset="utf-8"><title>cards</title><main>
      <div class="grid">${items.map(([n, p], i) => `<div class="card item-${i}"><div class="inner"><h3 class="title">${n}</h3><div class="price">${p}</div></div></div>`).join('')}</div>
      <div class="article">${Array.from({ length: 5 }, (_, i) => `<p class="para">Paragraph ${i} of plain text.</p>`).join('')}</div></main>`)
  }
  const page = (title: string, body: string) => { res.setHeader('content-type', 'text/html'); res.end(`<meta charset="utf-8"><title>${title}</title>${body}`) }
  const port = req.headers.host!.split(':')[1]
  // A paged table: Next replaces every row, which leaves the table's shape (and so the map) as it was.
  if (req.url === '/paged') return page('paged', `<main><table id="t"></table><button onclick="go(1)">Next</button><button>Delete</button><button>Delete all</button></main>
    <script>let p = 0; const go = d => { p += d; t.innerHTML = '<tr><th>Order</th><th>Status</th></tr>' + Array.from({ length: 30 }, (_, i) => '<tr><td>ORD-' + (p * 30 + i) + '</td><td>Paid</td></tr>').join('') }; go(0)</script>`)
  // Lists longer than one answer, each the way sites make them: pages behind a rel=next link (named so no label gives it
  // away), a "Load more" button, a list that grows when its end scrolls into view, and a button that adds nothing.
  if (req.url?.startsWith('/pg')) {
    const q = new URL(req.url, 'http://x').searchParams
    const [p, last, ms] = [Number(q.get('p')), Number(q.get('last')), Number(q.get('ms'))]
    // ms: a server that takes that long over every page. cover: page 2 comes with something over its next link.
    const cover = q.has('cover') && p === 2 ? '<div id="ov" style="position:fixed;inset:0;background:#fff"><button onclick="ov.remove()">Close</button></div>' : ''
    // mark: an optional part before the price, on the first row of every page but the first.
    const mark = (i: number) => (q.has('mark') && p > 0 && i === 0 ? '<div>New</div>' : '')
    return void setTimeout(() => page('pg', `<main><ul>${Array.from({ length: 4 }, (_, i) => `<li><h3>Item ${p * 4 + i}</h3>${mark(i)}<p>₹${p * 4 + i}00</p></li>`).join('')}</ul>${p < last ? `<a rel="next" href="/pg?last=${last}&p=${p + 1}${ms ? `&ms=${ms}` : ''}${q.has('cover') ? '&cover' : ''}${q.has('mark') ? '&mark' : ''}">Older</a>` : ''}</main>${cover}`), ms)
  }
  // A list paged only by numbered links: nothing marks one of them as the next page.
  if (req.url?.startsWith('/numbers')) {
    // Three pages; the current one is marked as ARIA marks it, and no link is marked as the next.
    const p = Number(new URL(req.url, 'http://x').searchParams.get('p') ?? 1)
    return page('numbers', `<main><ul>${[0, 1, 2].map(i => `<li><h3>Item ${(p - 1) * 3 + i}</h3><p>₹${(p - 1) * 3 + i}00</p></li>`).join('')}</ul>
      <nav aria-label="Pagination">${[1, 2, 3].map(n => `<a ${n === p ? 'aria-current="page" ' : ''}href="/numbers?p=${n}">${n}</a>`).join(' ')}</nav></main>`)
  }
  // Numbered links with nothing that says which page is the current one or the next.
  if (req.url === '/unmarked') return page('unmarked', `<main><ul><li><h3>Item 0</h3><p>₹0</p></li><li><h3>Item 1</h3><p>₹100</p></li><li><h3>Item 2</h3><p>₹200</p></li></ul><p><a href="/unmarked?p=1">1</a> <a href="/unmarked?p=2">2</a></p></main>`)
  // "Load more" whose rows come a second and a half after the press, with no request to wait on.
  if (req.url === '/latemore') return page('latemore', `<main><ul id="l"></ul><button id="b">Load more</button></main>
    <script>let n = 0; const add = () => { for (let k = 0; k < 5; k++, n++) l.insertAdjacentHTML('beforeend', '<li><h3>Item ' + n + '</h3><p>₹' + n + '00</p></li>'); if (n >= 15) b.hidden = true }; add(); b.onclick = () => setTimeout(add, 1500)</script>`)
  // "Load more" whose handler a script attaches after the button is shown (hydration): a press before that does nothing.
  if (req.url === '/hydrating') return page('hydrating', `<main><ul id="l"></ul><button id="b">Load more</button></main>
    <script>let n = 0; const add = () => { for (let k = 0; k < 5; k++, n++) l.insertAdjacentHTML('beforeend', '<li><h3>Item ' + n + '</h3><p>₹' + n + '00</p></li>'); if (n >= 15) b.hidden = true }; add(); setTimeout(() => { b.onclick = add }, 3000)</script>`)
  // A report viewer: the toolbar's Next Page stays, and each press shows "Loading..." at once and replaces the whole report (a new table,
  // inside layout tables, with a header row of plain cells) only when the server has rendered it, as a report viewer does.
  if (req.url?.startsWith('/viewer')) return page('viewer', `<main><div><button id="n">Next Page</button><span id="ld"></span></div>
    <table><tr><td><table><tr><td id="r"></td></tr></table></td></tr></table></main>
    <script>let p = 0; const draw = () => { r.innerHTML = '<table><tr><td>NAME</td><td>COUNTY</td></tr>' + [0, 1, 2].map(i => '<tr><td>Item ' + (p * 3 + i) + '</td><td>County ' + p + '</td></tr>').join('') + '</table>'; n.disabled = p >= 1 }
    draw(); n.onclick = () => { ld.textContent = 'Loading...'; fetch('/render?ms=' + location.search.slice(4)).then(() => { p++; ld.textContent = ''; draw() }) }</script>`)
  // A region the page marks busy (aria-busy) and fills in after two and a half seconds, with no request at all.
  if (req.url === '/busyregion') return page('busyregion', `<main><div id="r" aria-busy="true">Loading...</div><script>setTimeout(() => { r.textContent = 'Report ready: 42 rows'; r.removeAttribute('aria-busy') }, 2500)</script></main>`)
  if (req.url?.startsWith('/render?')) return setTimeout(() => page('render', 'ok'), Number(req.url.slice(11)))
  // "Load more" in German: its name is no help, only its place in the page.
  if (req.url === '/mehr') return page('mehr', `<main><ul id="l"></ul><button id="b">Mehr laden</button></main>
    <script>let n = 0; const add = () => { for (let k = 0; k < 5; k++, n++) l.insertAdjacentHTML('beforeend', '<li><h3>Item ' + n + '</h3><p>₹' + n + '00</p></li>'); if (n >= 15) b.hidden = true }; add(); b.onclick = () => setTimeout(add, 100)</script>`)
  // A list whose records link to a page each.
  if (req.url === '/things') return page('things', `<main><ul>${[1, 2, 3].map(n => `<li><h3><a href="/thing/${n}">Thing ${n}</a></h3><p>₹${n}00</p></li>`).join('')}</ul></main>`)
  if (req.url === '/things-gone') return page('things', `<main><ul>${[1, 2].map(n => `<li><h3><a href="/thing/${n}">Thing ${n}</a></h3><p>₹${n}00</p></li>`).join('')}<li><h3><a href="http://localhost:1/none">Thing 3</a></h3><p>₹300</p></li></ul></main>`)
  if (req.url?.startsWith('/thing/')) return page(`thing ${req.url.slice(7)}`, `<main><h1>Thing ${req.url.slice(7)}</h1><p>Weight ${req.url.slice(7)} kg</p><button onclick="s.hidden = false">Reveal</button><p id="s" hidden>Secret ${req.url.slice(7)}</p></main>`)
  // A paged shop: a navigation list longer than the items, items linking to pages that state facts as a table, a labelled line.
  if (req.url?.startsWith('/shop')) {
    const p = Number(new URL(req.url, 'http://x').searchParams.get('p') ?? 0)
    return page('shop', `<nav><ul>${['Home', 'Deals', 'Help', 'Cart', 'Account'].map(n => `<li><a href="/${n}">${n}</a></li>`).join('')}</ul></nav><main><ul>${[1, 2, 3].map(i => `<li><a href="/item/${p * 3 + i}">Item ${p * 3 + i}</a> <span>₹${(p * 3 + i) * 10}</span></li>`).join('')}</ul>${p < 1 ? '<a rel="next" href="/shop?p=1">Older</a>' : ''}</main>`)
  }
  if (req.url?.startsWith('/item/')) {
    const n = Number(req.url.slice(6))
    return page(`item ${n}`, `<main><h1>Item ${n}</h1><table><tr><th>UPC</th><td>u${n}</td></tr><tr><th>Availability</th><td>In stock (${n * 5} available)</td></tr></table><p><strong>Made:</strong> 19${n}0</p></main>`)
  }
  // Lists whose fields are named the ways HTML and schema.org name them: a <dt> for its <dd>, itemprop, aria-label,
  // and a JSON-LD property; the last has a rating whose label says its own value, which names nothing.
  // From page 1, rows have an extra part first, so the named fields are not in the same place.
  if (req.url?.startsWith('/named')) {
    const p = Number(new URL(req.url, 'http://x').searchParams.get('p') ?? 0)
    const items = [['Lamp', '5 kg', 'Kerala', 'Brass'], ['Desk', '9 kg', 'Goa', 'Teak']].map(([n, w, o, m]) => [n + p, w, o, m])
    const cards = [['Kettle', '3 L', 'Assam'], ['Pan', '2 L', 'Delhi']]
    const extra = p ? '<p class="tag">New</p>' : ''
    return page('named', `<main>
      <ul>${items.map(([n, w, o]) => `<li><h3>${n}</h3>${extra}<dl><dt>Weight</dt><dd>${w}</dd><dt>Origin</dt><dd>${o}</dd></dl></li>`).join('')}</ul>
      <ul>${items.map(([n, w, o]) => `<li><h3 itemprop="name">${n}</h3><div>${extra}<span itemprop="weight">${w}</span><span itemprop="origin">${o}</span></div></li>`).join('')}</ul>
      <ul>${items.map(([n, w, o], i) => `<li><h3>${n}</h3><p aria-label="Weight">${w}</p><p aria-label="${4 + i} out of 5 stars">${o}</p></li>`).join('')}</ul>
      <ul>${cards.map(([n, v, o]) => `<li><h3>${n}</h3><p>${v}</p><p>${o}</p></li>`).join('')}</ul>
      <script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'ItemList', itemListElement: cards.map(([name, size, countryOfOrigin]) => ({ '@type': 'Product', name, size, countryOfOrigin })) })}</script>
      ${p < 1 ? '<a rel="next" href="/named?p=1">Older</a>' : ''}</main>`)
  }
  if (req.url === '/more') return page('more', `<main><ul id="l"></ul><button id="b">Load more</button></main>
    <script>let n = 0; const add = () => { for (let k = 0; k < 5; k++, n++) l.insertAdjacentHTML('beforeend', '<li><h3>Item ' + n + '</h3><p>₹' + n + '00</p></li>'); if (n >= 15) b.hidden = true }; add(); b.onclick = () => setTimeout(add, 100)</script>`)
  if (req.url === '/infinite') return page('infinite', `<main><ul id="l"></ul><div id="end">end</div></main>
    <script>let n = 0; const add = () => { for (let k = 0; k < 5; k++, n++) l.insertAdjacentHTML('beforeend', '<li style="height:300px"><h3>Item ' + n + '</h3><p>₹' + n + '00</p></li>'); if (n >= 20) io.disconnect() }
    const io = new IntersectionObserver(es => { if (es[0].isIntersecting) add() }); add(); io.observe(end)</script>`)
  if (req.url === '/stuck') return page('stuck', `<main><ul><li><h3>Item 0</h3><p>₹0</p></li><li><h3>Item 1</h3><p>₹100</p></li><li><h3>Item 2</h3><p>₹200</p></li></ul><button>Load more</button></main>`)
  // A site that turns automated browsers away.
  // A page whose script never returns once its button is clicked: its renderer stops answering.
  if (req.url === '/freeze') return page('freeze', '<button onclick="for (;;) {}">Freeze</button>')
  // Product cards: the picture sits inside the product's link (one link hidden from assistive tech, as stores
  // do for a duplicate image link); one picture is inline data, not a URL.
  if (req.url === '/products') return page('products', `<ul>${[['Lamp', 500], ['Desk', 7200], ['Chair', 3100]].map(([name, price], i) =>
    `<li><a href="/p/${i + 1}"${i === 1 ? ' aria-hidden="true" tabindex="-1"' : ''}><img src="${i === 2 ? 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' : `/img/${i + 1}.jpg`}" alt="${name}"></a><h3><a href="/p/${i + 1}">${name}</a></h3><a href="/p/${i + 1}#reviews">reviews</a><span>₹${price}</span></li>`).join('')}</ul>`)
  // An image that says on the page whether it loaded.
  if (req.url === '/pictured') return page('pictured', `<img src="/pixel.gif" onload="p.textContent = 'image loaded'" onerror="p.textContent = 'image missing'"><p id="p">waiting</p>`)
  if (req.url === '/pixel.gif') { res.setHeader('content-type', 'image/gif'); return res.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')) }
  // Taller than Chrome can capture in one picture.
  if (req.url === '/tall') return page('tall', '<div style="height: 30000px">top</div>')
  if (req.url === '/refused') { res.statusCode = 403; return page('403 Forbidden', '<h1>403 Forbidden</h1>') }
  // A filter menu of 900 choices, hidden until its button opens it (GitHub's language picker).
  if (req.url === '/longmenu') return page('longmenu', `<main><h1>Trending</h1>${'<p>A repository description long enough to make the page bigger than the menu it opens.</p>'.repeat(400)}<button aria-haspopup="menu" onclick="m.hidden = false">Language: Any</button>
    <div role="menu" id="m" hidden>${Array.from({ length: 900 }, (_, i) => `<div role="menuitemradio" aria-checked="false">Language ${i}</div>`).join('')}</div></main>`)
  if (req.url === '/frames') return page('frames', `<p>outer</p><iframe src="/inner-same"></iframe><iframe src="http://localhost:${port}/inner-cross"></iframe>`)
  if (req.url === '/inner-same') return page('same', `<button onclick="this.textContent='same clicked'">Same button</button>`)
  if (req.url === '/inner-cross') return page('cross', `<input aria-label="Card number"><button onclick="document.querySelector('p').textContent = 'paid ' + document.querySelector('input').value">Pay</button><p>unpaid</p>`)
  if (req.url === '/dialogs') return page('dialogs', `<p id="r">nothing yet</p>
    <button onclick="r.textContent = confirm('Delete it?') ? 'deleted' : 'kept'">Delete</button>
    <button onclick="r.textContent = 'hello ' + prompt('Your name?', 'x')">Name</button>`)
  if (req.url === '/popup') return page('popup', `<a href="/page/popped" target="_blank">open help</a>`)
  if (req.url === '/download') return page('download', `<a href="/file.txt">get file</a>`)
  if (req.url === '/file.txt') { res.setHeader('content-disposition', 'attachment; filename="file.txt"'); return res.end('hello file') }
  if (req.url === '/upload') return page('upload', `<input type="file" id="f" aria-label="Resume"><p id="o">no resume</p>
    <button onclick="g.click()">Attach</button><input type="file" id="g" style="display:none"><p id="o2">no attachment</p>
    <script>f.onchange = () => o.textContent = 'resume ' + f.files[0].name; g.onchange = () => o2.textContent = 'attached ' + g.files[0].name</script>`)
  if (req.url === '/scroll') return page('scroll', `${Array.from({ length: 20 }, (_, i) => `<p style="height:60px">row ${i}</p>`).join('')}<div id="end">end</div>
    <script>let n = 20; new IntersectionObserver(es => { if (!es[0].isIntersecting) return; for (let k = 0; k < 5; k++) { const p = document.createElement('p'); p.style.height = '60px'; p.textContent = 'row ' + n++; end.before(p) } }).observe(end)</script>`)
  if (req.url === '/hover') return page('hover', `<button onmouseenter="s.hidden = false">Products</button><ul id="s" hidden><li><a href="/x">Laptops</a></li></ul>`)
  if (req.url === '/ready') return page('ready', `<button id="b" disabled onclick="o.textContent = 'go clicked'">Go</button><p id="o">waiting</p>
    <button onclick="o.textContent = 'never'">Under the wall</button><div style="position:fixed;left:0;right:0;bottom:0;height:300px;background:#fff" aria-label="Cookie wall">wall</div>
    <script>setTimeout(() => b.disabled = false, 800); document.querySelector('[aria-label="Cookie wall"]').style.top = document.querySelectorAll('button')[1].getBoundingClientRect().top - 5 + 'px'</script>`)
  if (req.url === '/busy') return page('busy', `<button onclick="o.textContent = 'pressed'">Press</button><p id="o">idle</p><p id="t">0</p><script>setInterval(() => t.textContent = Date.now(), 50)</script>`)
  // A picture the server never finishes sending: decoration cannot change the text, so it must not hold settle.
  if (req.url === '/slow-picture') return page('slow-picture', `<button onclick="document.body.append(Object.assign(new Image(), { src: '/never.gif' })); o.textContent = 'added'">Add</button><p id="o">text</p>`)
  if (req.url === '/never.gif') return
  if (req.url === '/later') return page('later', `<p>loading</p><script>setTimeout(() => document.body.insertAdjacentHTML('beforeend', '<p>ready now</p>'), 700)</script>`)
  if (req.url === '/api') return page('api', `<p id="o">loading</p><script>
    fetch('/api/items', { headers: { authorization: 'Bearer secret-token' } }).then(r => r.json()).then(j => o.textContent = j.items.join(', '))
    fetch('/collect?event=view'); navigator.sendBeacon('/beacon-in', 'x')</script>`)
  // One link and one form whose address is not a valid URL, among ordinary content.
  if (req.url === '/badlink') return page('badlink', '<p>Still readable.</p><a href="https://exa mple.com/">broken</a><a href="/about">About</a><form action="https://exa mple.com/go"><input name="q"></form>')
  // A page to read twice: a counter that changes one line, among lines that stay.
  if (req.url === '/counter') return page('counter', `<h1>Counter</h1>${'<p>A line that stays the same on every read of this page.</p>'.repeat(20)}<p id="c">count 0</p><button onclick="c.textContent = 'count ' + (+c.textContent.split(' ')[1] + 1)">Add</button>`)
  // A control the page replaces with a new element, as apps re-render a list.
  if (req.url === '/longrecords') return page('longrecords', `<ul>${Array.from({ length: 40 }, (_, i) => `<li><b>Item ${i}</b> <span>${'detail '.repeat(140)}</span></li>`).join('')}</ul>`)
  if (req.url === '/years') return page('years', `<p id="y">none</p>${[2022, 2023].map(n => `<button onclick="y.textContent = 'picked ${n}'">${n}</button>`).join('')}<button onclick="y.textContent = 'picked page'">Page 2023 of 2024</button>`)
  if (req.url === '/rerender') return page('rerender', `<p id="s">not yet</p><button id="t" onclick="s.textContent = 'hit'">Target</button><button onclick="t.replaceWith(t.cloneNode(true))">Swap</button>`)
  // Another site's request that never finishes (an ad server) beside the site's own data call.
  if (req.url === '/thirdparty') return page('thirdparty', `<p id="o">loading</p><script>fetch('http://localhost:${port}/hang').catch(() => {})
    fetch('/slow').then(r => r.text()).then(t => o.textContent = 'own data: ' + t)</script>`)
  // A page whose parsing waits on another site's script: until that comes, the document has no content.
  if (req.url === '/next') return page('next', `<a href="/report">Open the report</a>`)
  if (req.url === '/report') return page('report', `<script src="http://localhost:${port}/late.js"></script><h1>Quarterly report</h1><p>Revenue rose.</p>`)
  if (req.url === '/late.js') { res.setHeader('content-type', 'text/javascript'); return void setTimeout(() => res.end(''), 1200) }
  // Results served by another site's API a moment after the page loads.
  if (req.url === '/listing') return page('listing', `<p id="o">loading results</p><script>fetch('http://localhost:${port}/slow-api').then(r => r.text()).then(t => o.textContent = 'results: ' + t)</script>`)
  if (req.url === '/slow-api') { res.setHeader('access-control-allow-origin', '*'); return void setTimeout(() => res.end('slow data'), 800) }
  if (req.url === '/hang') return
  // Too many requests once, then the page.
  if (req.url === '/busy-site') {
    if (!tooMany++) { res.statusCode = 429; res.setHeader('retry-after', '1'); return page('429', '<h1>Too Many Requests</h1>') }
    return page('busy-site', '<p>served after the wait</p>')
  }
  // Results already in the page but shown only after a moment, as some search pages do.
  if (req.url === '/shown-late') return page('shown-late', `<style>.off { display: none }</style><p>Search</p>
    <ol id="r" class="off">${Array.from({ length: 60 }, (_, i) => `<li>Result ${i}: a result long enough to count as content on this page</li>`).join('')}</ol>
    <script>setTimeout(() => r.classList.remove('off'), 900)</script>`)
  // A document whose end arrives late: what came first is still readable.
  if (req.url === '/slowdoc') { res.setHeader('content-type', 'text/html'); res.write('<title>slowdoc</title><p>first part</p>'); return void setTimeout(() => res.end('<p>last part</p>'), 4000) }
  // An app that draws its page after the DOM has gone quiet: a timer, client-side rendering.
  if (req.url === '/draws-late') return page('draws-late', `<script>setTimeout(() => { document.body.innerHTML = '<p>Drawn at last</p>' }, 6000)</script>`)
  if (req.url === '/draws-soon') return page('draws-soon', `<script>setTimeout(() => { document.body.innerHTML = '<p>Drawn soon</p>' }, 1500)</script>`)
  // A banner over a control, with buttons that answer it.
  // A page of a site: its menu, its main content (short, or with ?long over what one answer's head holds), its footer.
  if (req.url?.startsWith('/article')) return page('article', `<nav aria-label="Site"><a href="/">Home</a> <a href="/about">About</a></nav>
    <main><h1>Field notes</h1><p>${'The reed beds were quiet at first light. '.repeat(req.url.includes('long') ? 150 : 12)}</p><p>The survey found 1,284 nests.</p><a href="/next">Next entry</a></main>
    <footer><a href="/terms">Terms</a></footer>`)
  // A page that replaces a control a moment after it loaded, as an app that re-renders does.
  if (req.url === '/replaced') return page('replaced', `<button id="a">Old offer</button><script>setTimeout(() => { a.outerHTML = '<button>New offer</button><p>Prices updated</p>' }, 1500)</script>`)
  // A box and a field that each share their name with a link elsewhere on the page.
  if (req.url === '/shared') return page('shared', `<label><input type="checkbox" onchange="o.textContent = 'terms ' + this.checked"> Terms</label>
    <label><input type="checkbox" onchange="o.textContent = 'offers ' + this.checked"> Send me offers</label>
    <label>Email <input oninput="o.textContent = 'email ' + this.value"></label><p id="o">none</p><footer><a href="/t">Terms</a> <a href="/e">Email</a> <a href="/o">Offers</a></footer>`)
  if (req.url === '/banner') return page('banner', `<button onclick="o.textContent = 'reached'">Behind</button><p id="o">not yet</p>
    <div id="b" style="position:fixed;inset:0;background:#fff"><p>We use cookies</p><button onclick="b.remove()">Reject all</button><button onclick="b.remove()">Accept all</button></div>`)
  // A styled checkbox: the real input is invisible under its own label, which is what a person clicks.
  if (req.url === '/styled') return page('styled', `<div style="position:relative"><input type="checkbox" id="r" style="position:absolute;left:0;top:0;opacity:0" onchange="o.textContent = 'recalls ' + r.checked">
    <label for="r" style="position:relative;display:block;height:30px">Recalls</label></div><p id="o">untouched</p>`)
  // Results the page holds but keeps hidden while it checks the visitor, on a page that never goes quiet.
  if (req.url === '/hidden-busy') return page('hidden-busy', `<p id="t">0</p>
    <ol id="r" style="visibility:hidden">${Array.from({ length: 60 }, (_, i) => `<li>Result ${i}: a result long enough to count as content on this page</li>`).join('')}</ol>
    <script>setInterval(() => t.textContent = Date.now(), 50); setTimeout(() => r.style.visibility = 'visible', 3000)</script>`)
  // A field that rewrites what is typed, and one outside any form, where Enter does nothing.
  if (req.url === '/fields') return page('fields', `<input aria-label="Code" oninput="this.value = this.value.toUpperCase()"><input aria-label="Loose">`)
  // A custom dropdown: a combobox that opens a listbox of options.
  if (req.url === '/combo') return page('combo', `<div role="combobox" aria-haspopup="listbox" aria-expanded="false" tabindex="0" aria-label="Plan" id="c" onclick="l.hidden = false; c.setAttribute('aria-expanded', 'true')">Free</div>
    <div role="listbox" id="l" hidden>${['Free', 'Pro', 'Team'].map(p => `<div role="option" onclick="c.textContent = '${p}'; l.hidden = true; o.textContent = 'plan ${p}'">${p}</div>`).join('')}</div><p id="o">plan Free</p>`)
  // A dropdown whose opening re-renders the page around it (every label changes, as Google Flights does).
  if (req.url === '/relabel') return page('relabel', `<nav><ul>${['Goa', 'Delhi', 'Pune', 'Kochi', 'Agra', 'Surat'].map(c => `<li><a href="/c/${c}">${c}</a></li>`).join('')}</ul></nav>
    <main><ul>${Array.from({ length: 8 }, (_, i) => `<li><span>Deal ${i}</span> <span>from ₹${1000 + i}</span></li>`).join('')}</ul>
    <div role="combobox" aria-label="Trip" aria-expanded="false" tabindex="0" id="c" onclick="opened()">Round trip</div>
    <div role="listbox" id="l" hidden><div role="option">Round trip</div><div role="option" onclick="o.textContent = 'trip One way'; l.hidden = true">One way</div></div><p id="o">trip Round trip</p></main>
    <script>function opened() { l.hidden = false; c.setAttribute('aria-expanded', 'true'); document.querySelectorAll('a, li span').forEach(e => e.textContent = 'City image for ' + e.textContent) }</script>`)
  // A date picker whose days are labelled cells clicked through one listener at the root (as React does),
  // beside a data grid whose cells are named by what they show.
  if (req.url === '/datepicker') return page('datepicker', `<input aria-label="Date of birth" onclick="d.hidden = false"><p id="o">none</p>
    <div id="d" role="dialog" aria-label="Choose Date" hidden><div role="grid">${[0, 1].map(w => `<div role="row">${Array.from({ length: 7 }, (_, k) => w * 7 + k + 9).map(n => `<div role="gridcell" tabindex="-1" aria-label="Choose March ${n}th, 1998">${n}</div>`).join('')}</div>`).join('')}</div></div>
    <div role="grid" aria-label="Scores"><div role="row"><div role="gridcell">Asha</div><div role="gridcell">91</div></div><div role="row"><div role="gridcell">Ravi</div><div role="gridcell">84</div></div></div>
    <script>document.addEventListener('click', e => { const c = e.target.closest('[aria-label^=Choose]'); if (c) { o.textContent = 'picked ' + c.textContent; d.hidden = true } })</script>`)
  const results = req.url?.match(/^\/results\/(\d)$/)
  if (results) return page(`results ${results[1]}`, `<header><a href="/">Home</a> <a href="/deals">Deals</a> <a href="/help">Help</a><p>Free delivery on every order</p></header><main><p>Page ${results[1]}</p>${'<button>Add to cart</button>'.repeat(+results[1])}</main><nav aria-label="Pagination"><a href="/results/${+results[1] + 1}">Next</a></nav>`)
  // A page laid out as three same-looking columns, each holding a region (a web app's shell): layout, not records.
  if (req.url === '/shell') return page('shell', ['<nav aria-label="Folders"><a href="/in">Inbox</a><a href="/sent">Sent</a></nav>',
    '<header><h2>Mail</h2><input aria-label="Search mail"></header>', '<main><h2>Hello</h2><p>The message.</p></main>']
    .map(r => `<div class="col"><p>part</p>${r}</div>`).join('') +
    // Cards that each hold a form (Add to cart) are still records.
    ['Lamp', 'Desk', 'Chair'].map(n => `<div class="card"><h3>${n}</h3><form aria-label="Add ${n}"><button>Add to cart</button></form></div>`).join(''))
  // An API answer longer than net show prints.
  if (req.url === '/catalog') return page('catalog', `<p id="o">loading</p><script>fetch('/api/catalog').then(r => r.json()).then(j => o.textContent = j.length + ' items')</script>`)
  if (req.url === '/api/catalog') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify(Array.from({ length: 500 }, (_, i) => ({ id: i, name: `item ${i}` })))) }
  if (req.url === '/api/items') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ items: ['tea', 'coffee'] })) }
  if (req.url?.startsWith('/collect') || req.url === '/beacon-in') { res.statusCode = 204; return res.end() }
  if (req.url === '/where') return page('where', `<button onclick="navigator.geolocation.getCurrentPosition(p => o.textContent = 'at ' + p.coords.latitude, e => o.textContent = 'denied')">Locate</button><p id="o">unknown</p>`)
  if (req.url === '/signin') { res.setHeader('set-cookie', 'sid=signed-in; Path=/; Max-Age=3600'); return page('signin', '<p>signed in</p>') }
  if (req.url === '/who') return page('who', `<p>who: ${/sid=signed-in/.test(req.headers.cookie ?? '') ? 'signed in' : 'anonymous'}</p>`)
  if (req.url === '/reveal') return page('reveal', `
    <button aria-haspopup="menu" aria-expanded="false" aria-controls="m">Products</button>
    <ul id="m" role="menu" hidden><li role="menuitem">Laptops</li><li role="menuitem">Phones</li></ul>
    <details><summary>Shipping</summary><p>Ships in 2 days, free over ₹500</p></details>
    <button id="h">Deals</button><button onmouseenter="void 0">Inline hover</button><button>Plain</button>
    <script>h.addEventListener('mouseenter', () => {})</script>`)
  if (req.url === '/canvas') return page('canvas', `<canvas id="c" width="400" height="120"></canvas><script>
    const g = c.getContext('2d'); g.font = '14px sans-serif'
    g.fillText('stale', 10, 100); g.clearRect(0, 80, 400, 40)
    g.fillText('Name', 10, 20); g.fillText('Price', 200, 20); g.fillText('Tea', 10, 50); g.fillText('₹40', 200, 50)</script>`)
  if (req.url === '/menus') return page('menus', `
    <div role="menubar"><button aria-haspopup="menu" aria-expanded="false" data-m="file">File</button>
    <button aria-haspopup="menu" aria-expanded="false" data-m="edit">Edit</button></div>
    <button onclick="o.textContent = 'deleted'">Delete everything</button><p id="o">nothing done</p>
    <script>
      // Menus are built only when opened, as Google's are; Escape closes the newest one.
      const MENUS = { file: [['New'], ['Download', 'dl'], ['Print']], dl: [['CSV'], ['PDF']], edit: [['Undo'], ['Redo']] }
      const open = []
      function show(key, by) {
        by.setAttribute('aria-expanded', 'true')
        const m = document.createElement('div'); m.setAttribute('role', 'menu')
        for (const [name, sub] of MENUS[key]) {
          const b = document.createElement('button'); b.setAttribute('role', 'menuitem'); b.textContent = name
          if (sub) { b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false'); b.onclick = () => show(sub, b) }
          else b.onclick = () => { o.textContent = 'did ' + name; while (open.length) close() }
          m.append(b)
        }
        document.body.append(m); open.push([m, by])
      }
      function close() { const [m, by] = open.pop(); m.remove(); by.setAttribute('aria-expanded', 'false') }
      document.querySelectorAll('[data-m]').forEach(b => b.onclick = () => show(b.dataset.m, b))
      addEventListener('keydown', e => { if (e.key === 'Escape' && open.length) close() })
    </script>`)
  if (req.url === '/form2') return page('form2', `<form onsubmit="event.preventDefault(); o.textContent = 'submitted ' + q.value">
    <input id="q" aria-label="Query"><input type="checkbox" aria-label="Agree">
    <div role="checkbox" aria-checked="false" tabindex="0" aria-label="Newsletter" style="width:16px;height:16px;border:1px solid" onclick="this.setAttribute('aria-checked', String(this.getAttribute('aria-checked') !== 'true'))"></div></form>
    <p id="o">nothing</p><input id="k" aria-label="Keys"><p>keydowns: <span id="kc">0</span></p>
    <script>k.addEventListener('keydown', () => kc.textContent = +kc.textContent + 1)</script>`)
  if (req.url === '/drag') return page('drag', `<div role="button" draggable="true" ondragstart="event.dataTransfer.setData('text', 'card A')">Card A</div>
    <section aria-label="Done" style="height:80px" ondragover="event.preventDefault()" ondrop="event.preventDefault(); r.textContent = 'dropped ' + event.dataTransfer.getData('text')">Done column</section>
    <div role="button" id="b2" onmousedown="window.held = true">Card B</div>
    <section aria-label="Later" style="height:80px" onmouseup="if (window.held) r.textContent = 'moved card B'">Later column</section><p id="r">nothing moved</p>`)
  if (req.url === '/store') return page('store', `<p>stored</p><script>localStorage.setItem('theme', 'dark'); sessionStorage.setItem('step', '2')</script>`)
  if (req.url === '/leave') return page('leave', `<input aria-label="Draft"><script>addEventListener('beforeunload', e => { e.preventDefault(); e.returnValue = '' })</script>`)
  if (req.url === '/poll') return void setTimeout(() => res.end('tick'), 1500)
  if (req.url === '/slow') return void setTimeout(() => res.end('slow data'), 800)
  if (req.url?.startsWith('/lag/')) lagHits[req.url] = (lagHits[req.url] ?? 0) + 1
  if (req.url?.startsWith('/lag/')) return void setTimeout(() => { res.setHeader('content-type', 'text/html'); res.end(`<title>lag</title><p>lagged ${req.url}</p>`) }, 2500)
  if (req.url === '/channel') return page('channel', `<p id="o">ready</p>
    <button onclick="o.textContent = 'clicked'">Quick</button>
    <button onclick="fetch('/slow').then(r => r.text()).then(t => o.textContent = 'loaded ' + t)">Load</button>
    <script>(async function poll() { for (;;) await fetch('/poll').then(r => r.text()) })()</script>`)
  // Sections a page keeps closed: a link to the section's id (an accordion); aria-controls and <details> the reader already says.
  if (req.url === '/accordion') return page('accordion', `<main><h1>Project</h1>
    <h2><a href="#s1" id="h1">First Submission</a></h2><ul id="s1" hidden><li><a href="/files/cover.pdf">Cover Letter</a></li></ul>
    <h2><a href="#s2">Second Submission</a></h2><ul id="s2" style="display:none"><li><a href="/files/matrix.pdf">Comment Matrix</a></li></ul>
    <button aria-controls="s3">More files</button><div id="s3" hidden><a href="/files/plan.pdf">Site Plan</a></div>
    <details><summary>Notices</summary><a href="/files/notice.pdf">Notice of Application</a></details></main>
    <script>document.querySelectorAll('h2 a, button').forEach(c => c.onclick = e => { e.preventDefault(); const t = document.getElementById(c.getAttribute('href')?.slice(1) ?? c.getAttribute('aria-controls')); t.hidden = false; t.style.display = 'block' })</script>`)
  if (req.url === '/clicky') return page('clicky', `<div id="a">Open report</div><span onclick="o.textContent = 'inline'">Inline one</span>
    <div id="w"><button>Real button</button></div><div id="d">Delegated</div>
    <a tabindex="0">Keyboard one</a><a tabindex="-1">Skipped one</a><p id="o">none</p>
    <script>a.addEventListener('click', () => o.textContent = 'report opened'); w.addEventListener('click', () => {})
      document.addEventListener('click', e => { if (e.target.id === 'd') o.textContent = 'delegated' })</script>`)
  if (req.url === '/card') return page('card', `<style>.card { position: relative; width: 400px; height: 60px; cursor: pointer; border: 1px solid }
    .card input { cursor: default } .card button { position: absolute; left: 150px; width: 100px; height: 60px; top: 0; cursor: default }</style>
    <div class="card" data-id="pranay"><input type="checkbox" aria-label="Select conversation"> Pranay Prateek, You: Hey Pranay <button aria-label="Options" id="opt">...</button></div>
    <div class="card" data-id="karim"><input type="checkbox" aria-label="Select conversation"> Karim Rahme, Thanks <button aria-label="Options">...</button></div><p id="o">none</p>
    <script>document.addEventListener('click', e => { const b = e.target.closest('button'), c = e.target.closest('.card'); if (b) o.textContent = 'options'; else if (e.target.type !== 'checkbox' && c) o.textContent = 'thread ' + c.dataset.id })</script>`)
  if (req.url === '/parity') return page('parity', `<header><a href="/">Home</a><nav aria-label="Main"><a href="/a">About</a> <a href="/b">Blog</a></nav></header>
    <main><h1>Title</h1><p>Text with an <a href="/c">inline link</a>.</p>
    <form aria-label="Signup"><label for="e">Email</label><input id="e" type="email"><label><input type="checkbox" name="t"> Terms</label>
    <select aria-label="Plan"><option>Free</option><option>Pro</option></select><textarea aria-label="Note"></textarea><button>Join</button></form>
    <ul><li>One</li><li>Two</li></ul><table><tr><th>Name</th></tr><tr><td>A</td></tr></table></main><footer>© 2026</footer>`)
  if (req.url === '/mouse') return page('mouse', `<button ondblclick="o.textContent = 'double'" oncontextmenu="event.preventDefault(); o.textContent = 'context menu'">Target</button><p id="o">none</p>`)
  if (req.url === '/watch') {
    // Counts every DOM change that is not its own counter update.
    res.setHeader('content-type', 'text/html')
    return res.end(`<title>watch</title><p>mutations: <span id="n">0</span></p><a href="/x">a link</a><input aria-label="field">
      <script>let n = 0; const out = document.getElementById('n')
      new MutationObserver(ms => { const mine = ms.filter(m => !out.contains(m.target)); if (mine.length) out.textContent = n += mine.length })
        .observe(document, { subtree: true, childList: true, attributes: true, characterData: true })</script>`)
  }
  if (req.url === '/delta') {
    res.setHeader('content-type', 'text/html')
    return res.end(`<title>delta</title>${Array.from({ length: 30 }, (_, i) => `<p>story ${i}</p>`).join('')}
      <button onclick="const p = document.createElement('p'); p.textContent = 'loaded more'; document.body.append(p)">More</button>
      <a href="/page/next">next page</a>`)
  }
  if (req.url === '/spa') {
    res.setHeader('content-type', 'text/html')
    return res.end(`<title>spa</title>${Array.from({ length: 20 }, (_, i) => `<p>item ${i}</p>`).join('')}
      <button onclick="history.pushState({}, '', '/spa?step=2'); this.textContent = 'Step 2'">Next</button>`)
  }
  if (req.url === '/modal') {
    res.setHeader('content-type', 'text/html')
    return res.end(`<title>modal</title><p>background text</p><button>behind</button>
      <dialog aria-label="Pick a city"><button>Delhi</button></dialog>
      <button onclick="document.querySelector('dialog').showModal()">Open</button>`)
  }
  if (req.url === '/long') {
    res.setHeader('content-type', 'text/html')
    return res.end(`<title>long</title>${Array.from({ length: 600 }, (_, i) => `<p>line ${i} ${'x'.repeat(250)}</p>`).join('')}`)
  }
  if (req.url?.startsWith('/page/')) {
    res.setHeader('content-type', 'text/html')
    return res.end(`<title>${req.url.slice(6)}</title><p>page ${req.url.slice(6)}</p>`)
  }
  if (req.url === '/api/book') {
    let body = ''
    req.on('data', c => (body += c))
    req.on('end', () => {
      booked = JSON.parse(body).city
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ message: `Booked ${booked}, confirmation AL-7` }))
    })
    return
  }
  res.setHeader('content-type', 'text/html')
  res.end(APP)
})

const home = mkdtempSync(join(tmpdir(), 'al-'))
// Short waits so the failure paths (covered, never quiet) are tested in seconds, not the defaults.
writeFileSync(join(home, 'policy.json'), JSON.stringify({ 'actions.timeoutMs': 1500, 'settle.deadlineMs': 2000, 'settle.hiddenMs': 6000, 'wait.timeoutMs': 3000, 'command.timeoutMs': 8000, 'read.timeoutMs': 5000, 'load.domMs': 2000, 'each.concurrency': 3, 'get.rounds': 6 }))
const upload = join(home, 'upload-test.txt')
writeFileSync(upload, 'resume')
// Deep enough that home/daemon.sock passes the ~104-byte Unix socket path limit.
const deepHome = join(home, 'deep', 'd'.repeat(110))

function runIn(dir: string, ...args: string[]): Promise<{ code: number; out: string }> {
  return new Promise(resolve => {
    // node --import tsx, not npx: npx is a .cmd script on Windows, which execFile cannot run.
    execFile(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], { env: { ...process.env, BROWSER_LAYER_HOME: dir }, timeout: 120000 }, (err, stdout, stderr) =>
      resolve({ code: err ? (err as { code?: number }).code ?? 1 : 0, out: stdout + stderr }))
  })
}

const run = (...args: string[]) => runIn(home, ...args)

// Kill every process whose command line contains `arg`: pkill where there is one, CIM on Windows.
const killByArgument = (arg: string) => new Promise(r => (process.platform === 'win32'
  ? execFile('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${arg.replace(/'/g, "''")}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`], r)
  : execFile('pkill', ['-f', arg], r)))
// These tests check page content. A page arrives whole or as a map, and a read folds what the arrival gave, so the
// page is read, then asked for in full again, which is always all of it.
const openRead = async (url: string) => { await run('tab', url); await run('read'); return run('read', '--full') }

const ref = (out: string, what: RegExp) => {
  const m = out.match(new RegExp(`\\[(\\d+)\\] ${what.source}`))
  assert.ok(m, `no ref for ${what} in:\n${out}`)
  return m[1]
}

before(() => new Promise<void>(r => server.listen(0, '127.0.0.1', () => {
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  r()
})))
after(async () => {
  await run('stop')
  await runIn(deepHome, 'stop')
  // /hang never answers: its connection is closed here, or the server would wait on it forever.
  server.closeAllConnections()
  server.close()
  rmSync(home, { recursive: true, force: true })
})

test('plain fetch sees an empty shell', async () => {
  const { out } = await run('open', base)
  assert.doesNotMatch(out, /Plan a trip/)
})

test('a live tab runs the JS: type, pick a suggestion, click, read the result and the API under it', async () => {
  let r = await openRead(base)
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /Plan a trip/)
  assert.doesNotMatch(r.out, /hidden promo/)
  assert.match(r.out, /button "Book"\s+disabled/)

  r = await run('type', ref(r.out, /textbox "City"/), 'de')
  assert.match(r.out, /textbox "City"\s+= "de"\s+focused/)
  r = await run('click', ref(r.out, /option "Delhi"/))
  assert.match(r.out, /= "Delhi"/)
  r = await run('click', ref(r.out, /button "Book"/))
  assert.match(r.out, /Booked Delhi, confirmation AL-7/)
  assert.equal(booked, 'Delhi')

  r = await run('net')
  assert.match(r.out, /POST\s+200\s+\/api\/book\s+application\/json\s+body: \{"city":"Delhi"\}/)
})

test('a fast-path login survives live commands, and live tabs see it', async () => {
  await run('tab', `${base}/page/x`)
  await run('open', `${base}/login`)
  await run('read')
  let r = await run('open', `${base}/whoami`)
  assert.match(r.out, /fast cookie: yes/)
  r = await openRead(`${base}/whoami`)
  assert.match(r.out, /fast cookie: yes/)
})

test('close --all closes every tab of the session and no other', async () => {
  await run('--session', 'x', 'tab', `${base}/page/one`, `${base}/page/two`, `${base}/page/three`)
  await run('--session', 'y', 'tab', `${base}/page/other`)
  assert.match((await run('--session', 'x', 'close', '--all')).out, /closed 3 tabs/)
  assert.match((await run('--session', 'x', 'tabs')).out, /no live tabs/)
  assert.match((await run('--session', 'y', 'tabs')).out, /other/)
})

test('sessions keep their own tabs and cannot touch each other', async () => {
  const a = await run('--session', 'a', 'tab', `${base}/page/alpha`)
  await run('--session', 'b', 'tab', `${base}/page/beta`)
  const aId = a.out.match(/^tab (\d+)/)![1]
  assert.match((await run('--session', 'a', 'read')).out, /page alpha/)
  assert.match((await run('--session', 'b', 'read')).out, /page beta/)
  assert.doesNotMatch((await run('--session', 'b', 'tabs')).out, /alpha/)
  const r = await run('--session', 'b', 'use', aId)
  assert.equal(r.code, 1)
  assert.match(r.out, /belongs to session "a"/)
})

test('use answers with the tab it switched to, not its map: agents read right after switching', async () => {
  const opened = await run('--session', 'u', 'tab', `${base}/page/alpha`, `${base}/page/beta`)
  const [first, second] = [...opened.out.matchAll(/^tab (\d+)/gm)].map(m => m[1])
  await run('--session', 'u', 'use', second)
  const r = await run('--session', 'u', 'use', first)
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, new RegExp(`^tab ${first} +\\S+/page/alpha`))
  assert.doesNotMatch(r.out, /outside any region/)
  assert.match((await run('--session', 'u', 'map')).out, /outside any region/)
})

test('stop in a named session closes that session\'s tabs and leaves the browser to the others', async () => {
  await run('--session', 'sa', 'tab', `${base}/page/alpha`)
  await run('--session', 'sb', 'tab', `${base}/page/beta`)
  const r = await run('--session', 'sa', 'stop')
  assert.equal(r.code, 0, r.out)
  assert.match((await run('--session', 'sa', 'tabs')).out, /no live tabs/)
  assert.match((await run('--session', 'sb', 'read')).out, /page beta/)
})

test('two commands from cold start one daemon, and both tabs live in it', async () => {
  await run('stop')
  const [one, two] = await Promise.all([run('--session', 'c', 'tab', `${base}/page/one`), run('--session', 'c', 'tab', `${base}/page/two`)])
  assert.equal(one.code, 0, one.out)
  assert.equal(two.code, 0, two.out)
  const tabs = (await run('--session', 'c', 'tabs')).out
  assert.match(tabs, /page\/one/)
  assert.match(tabs, /page\/two/)
})

test('sessions run at the same time: slow pages in four sessions take as long as one, and a session keeps its own order', async () => {
  const t0 = Date.now()
  const all = await Promise.all(['p', 'q', 'r', 's'].map(s => run('--session', s, 'tab', `${base}/lag/${s}`)))
  const took = Date.now() - t0
  for (const r of all) assert.equal(r.code, 0, r.out)
  assert.ok(took < 2.5 * 2500, `took ${took} ms: one after another would be over ${4 * 2500} ms`)
  assert.match((await run('--session', 'r', 'read')).out, /lagged \/lag\/r/)
  assert.match((await run('--session', 'p', 'tabs')).out, /lag\/p/)
  assert.doesNotMatch((await run('--session', 'p', 'tabs')).out, /lag\/q/)
})

test('tab with several addresses opens them together, answers with each map, and the first is current', async () => {
  const urls = ['a', 'b', 'c'].map(s => `${base}/lag/${s}`)
  const t0 = Date.now()
  const r = await run('--session', 'multi', 'tab', ...urls, `${base}/page/ok`)
  assert.ok(Date.now() - t0 < 2 * 2500, `took ${Date.now() - t0} ms`)
  assert.equal(r.code, 0, r.out)
  for (const u of ['lag/a', 'lag/b', 'lag/c', 'page/ok']) assert.match(r.out, new RegExp(`tab \\d+  \\S*${u}`))
  assert.match((await run('--session', 'multi', 'tabs')).out, /^\* \d+  \S*lag\/a/m)
  const bad = await run('--session', 'multi', 'tab', `${base}/page/ok2`, 'http://127.0.0.1:1/')
  assert.match(bad.out, /tab \d+  \S*page\/ok2/)
  assert.match(bad.out, /http:\/\/127\.0\.0\.1:1\/  → error: /)
})

test('the live view: one line per row, aria-hidden text without refs, hidden labels clipped, links only when useful', async () => {
  const { code, out } = await openRead(`${base}/view`)
  assert.equal(code, 0, out)
  assert.match(out, /^• 7:00 AM – 9:10 AM · IndiGo · ₹6,895$/m)
  assert.match(out, /^• 4:15 AM – 6:25 AM · SpiceJet · ₹7,118$/m)
  assert.match(out, /^## Stacked$\n^first line$\n^second line$/m)
  assert.match(out, /^BOM – DEL$\n^ghost$/m)
  assert.doesNotMatch(out, /button "ghost"|behind the dialog/)
  assert.match(out, /link → \/vote\?id=1/)
  assert.match(out, /link "About us"(?! →)/)
  assert.match(out, /link "Elsewhere" → example\.org/)
  // Its name is on screen inside longer text, only formatted differently: a visible name, never cut.
  assert.match(out, /link "Chhatrapati Shivaji Maharaj International Airport Mumbai \(BOM\)"/)
  const label = out.match(/button "(From 6895[^"]*)"/)
  // Its visible text is "Select"; the long name is a hidden label, so it gets the shorter cap.
  assert.ok(label && label[1].length === DEFAULTS['render.labelChars'] && label[1].endsWith('…'), out)
})

test('the map is the page as regions; read <ref> opens one region', async () => {
  await run('tab', `${base}/regions`)
  const map = await run('map')
  assert.match(map.out, /^\[\d+\] navigation "Main"\n  links: \[\d+\] link "Home" · \[\d+\] link "About"$/m)
  assert.match(map.out, /^\[\d+\] search\n  fields: \[\d+\] searchbox "Search flights"\n  actions: \[\d+\] button "Go"$/m)
  assert.match(map.out, /^\[\d+\] main\n  headings: Results\n  \[\d+\] list of 12: • Flight 0 · ₹100 …$/m)
  assert.doesNotMatch(map.out, /Flight 5/)
  const zoom = await run('read', ref(map.out, /main/))
  assert.match(zoom.out, /Flight 5 · ₹105/)
  assert.doesNotMatch(zoom.out, /About/)
})

test('get turns a list or table into records that line up, sort as numbers, and limit', async () => {
  await run('tab', `${base}/data`)
  const map = await run('map')
  const list = ref(map.out, /list of 4/)
  const table = ref(map.out, /table of 2: columns Name · Size/)
  const all = await run('get', list)
  assert.match(all.out, /\[\d+\] list: 4 records, 4 columns/)
  assert.match(all.out, /^c1\tc2\tc3\tc4$/m)
  // The badge gets its own column; it does not push airline or price out of theirs.
  assert.match(all.out, /^11:30 AM\tIndiGo\t₹9,500\t$/m)
  assert.match(all.out, /^1:05 PM\tAir India\t₹12,300\tBest$/m)
  const cheap = await run('get', list, '--sort', 'c3', '--limit', '2', '--cols', 'c2,c3')
  assert.match(cheap.out, /sorted by c3, first 2/)
  assert.match(cheap.out, /^c2\tc3\nAkasa\t₹980\nIndiGo\t₹9,500$/m)
  const dear = await run('get', list, '--sort', 'c3', '--desc', '--limit', '1', '--cols', 'c3')
  assert.match(dear.out, /^c3\n₹1,05,000$/m)
  const late = await run('get', list, '--sort', 'c1', '--desc', '--limit', '1', '--cols', 'c1')
  assert.match(late.out, /^c1\n10:00 PM$/m)
  const files = await run('get', table, '--sort', 'Size', '--cols', 'Name')
  assert.match(files.out, /^c1 Name\nb\.txt\na\.txt$/m)
  const bad = await run('get', list, '--sort', 'price')
  assert.equal(bad.code, 1)
  assert.match(bad.out, /no column "price"; columns are c1, c2, c3, c4/)
})

test('get --all follows the list to its end: a rel=next link, Load more, a scroll; each says how it ended', async () => {
  const out = join(home, 'all.tsv')
  const lines = () => readFileSync(out, 'utf8').trimEnd().split('\n')
  const list = async (path: string) => ref((await run('tab', `${base}${path}`)).out, /list of \d+/)
  const pages = await run('get', await list('/pg?last=2&p=0'), '--all', '--out', out)
  assert.match(pages.out, /12 records, 2 columns/)
  assert.match(pages.out, /ended: no next link on the last page/)
  // A read does not move the tab: the list is left on the page the call found it on.
  assert.match((await run('eval', 'location.search')).out, /p=0/)
  assert.deepEqual(lines().slice(1).map(l => l.split('\t')[0]), Array.from({ length: 12 }, (_, i) => `Item ${i}`))
  const more = await run('get', await list('/more'), '--all', '--out', out)
  assert.match(more.out, /15 records/)
  assert.match(more.out, /ended: no "Load more" on the last page/)
  assert.equal(lines().length, 16)
  const scrolled = await run('get', await list('/infinite'), '--all', '--out', out)
  assert.match(scrolled.out, /20 records/)
  assert.match(scrolled.out, /ended: scrolling to the end brought nothing more/)
  assert.equal(lines().length, 21)
  const stuck = await run('get', await list('/stuck'), '--all', '--out', out)
  assert.match(stuck.out, /3 records/)
  // A press whose effect is late is waited for before "nothing new" is said.
  assert.match((await run('get', await list('/latemore'), '--all', '--out', out)).out, /15 records.*ended: no "Load more" on the last page/)
  // A press that was lost (the handler not attached yet) is made once more before it is said to have brought nothing.
  assert.match((await run('get', await list('/hydrating'), '--all', '--out', out)).out, /15 records.*ended: no "Load more" on the last page/)
  // An end is said only when the page shows one: a control that did nothing, or no way to more at all, is not an end.
  assert.match(stuck.out, /not shown to be complete: "Load more" was pressed and nothing new came/)
  const unmarked = await run('get', await list('/unmarked'), '--all', '--out', out)
  assert.match(unmarked.out, /3 records/)
  // Most lists are one page. Nothing on this one leads to more, and the answer says that, without doubting what it has.
  assert.match(unmarked.out, /all this page shows: no next link or control leads to more, and scrolling brought nothing \(--more <ref\|name> names a control that does\)/)
  // A pager says which page is the current one (aria-current): the link after it is the next page, in any language.
  const numbers = await run('get', await list('/numbers'), '--all', '--out', out)
  assert.match(numbers.out, /9 records/)
  assert.match(numbers.out, /ended: no next link on the last page/)
  // A control only the agent can tell is the way to more is named by it.
  assert.match((await run('get', await list('/mehr'), '--all', '--out', out)).out, /5 records.*all this page shows/)
  const named = await run('get', ref((await run('map')).out, /list of \d+/), '--all', '--more', 'Mehr laden', '--out', out)
  assert.match(named.out, /15 records/)
  assert.match(named.out, /ended: no "Mehr laden" on the last page/)
  // A call turns at most get.rounds pages. It stops with what it has, and the same command carries on: in the tab where
  // it stopped, or, in another tab on the list, from the address it had reached.
  const bound = await run('get', await list('/pg?last=40&p=0'), '--all', '--out', out)
  assert.match(bound.out, new RegExp(`${4 * (6 + 1)} records`))
  assert.match(bound.out, /stopped: 6 pages turned, the most in one call \(get\.rounds\); the same command carries on/)
  assert.match((await run('get', ref((await run('map')).out, /list of \d+/), '--all', '--out', out)).out, new RegExp(`${4 * (12 + 1)} records`))
  assert.match((await run('get', await list('/pg?last=40&p=0'), '--all', '--out', out)).out, new RegExp(`${4 * (18 + 1)} records`))
  const plain = await run('get', await list('/pg?last=2&p=0'), '--all')
  assert.match(plain.out, /12 records/)
  assert.match(plain.out, /Item 11\t₹1100/)
})

test('get --all pages a report whose every press waits on a slow server and replaces the whole table', async () => {
  const out = join(home, 'report.tsv')
  const all = await run('get', ref((await run('tab', `${base}/viewer?ms=7000`)).out, /list of \d+/), '--all', '--out', out)
  assert.match(all.out, /ended: no "Next Page" on the last page/)
  assert.match(readFileSync(out, 'utf8'), /Item 5\tCounty 1/)
})

test('read does not answer a page that still says Loading: it waits for the requests in flight and for what the page marks busy', async () => {
  await run('tab', `${base}/viewer?ms=4000`)
  await run('click', 'Next Page')
  const after = (await run('read')).out
  assert.doesNotMatch(after, /Loading\.\.\./)
  assert.match(after, /Item 3/)
  await run('tab', `${base}/busyregion`)
  assert.match((await run('read', '--full')).out, /Report ready: 42 rows/)
})

test('a field is in the same column on every page of get --all, wherever an optional part first appears', async () => {
  const out = join(home, 'columns.tsv')
  await run('get', ref((await run('tab', `${base}/pg?last=2&p=0&mark`)).out, /list of \d+/), '--all', '--out', out)
  const rows = readFileSync(out, 'utf8').trimEnd().split('\n').slice(1).map(l => l.split('\t'))
  assert.equal(rows.length, 12)
  assert.deepEqual(rows.map(r => r[1]), Array.from({ length: 12 }, (_, i) => `₹${i}00`))
  assert.deepEqual(rows.filter(r => r[2]).map(r => r[0]), ['Item 4', 'Item 8'])
})

test('a list\'s columns are named by what the page calls them: <dt>, itemprop, aria-label, schema.org; a name that changes from row to row is none', async () => {
  const lists = (await run('tab', `${base}/named`)).out.match(/\[(\d+)\] list of 2/g)!.map(m => m.match(/\d+/)![0])
  assert.equal(lists.length, 4)
  const header = async (list: string, ...flags: string[]) => (await run('get', list, ...flags)).out.split('\n').find(l => /^c1\b/.test(l))
  assert.equal(await header(lists[0]), 'c1\tc2 Weight\tc3 Origin')
  assert.equal(await header(lists[1]), 'c1 name\tc2 weight\tc3 origin')
  assert.equal(await header(lists[2]), 'c1\tc2 Weight\tc3')
  assert.equal(await header(lists[3]), 'c1 name\tc2 size\tc3 countryOfOrigin')
  assert.match((await run('get', lists[0], '--sort', 'Weight', '--desc', '--cols', 'c1')).out, /^c1\nDesk0\nLamp0$/m)
})

test('get --all keeps a column\'s name with its field when a later page puts a new part before it', async () => {
  const out = join(home, 'named.tsv')
  const lists = (await run('tab', `${base}/named`)).out.match(/\[(\d+)\] list of 2/g)!.map(m => m.match(/\d+/)![0])
  await run('get', lists[0], '--all', '--out', out)
  assert.equal(readFileSync(out, 'utf8').split('\n')[0], 'c1\tc2 Weight\tc3 Origin\tc4')
})

test('each takes its addresses from records: a list on the page, or a file get saved', async () => {
  const list = ref((await run('tab', `${base}/things`)).out, /list of 3/)
  const fromList = await run('each', 'find Weight', '--from', list)
  for (const n of [1, 2, 3]) assert.match(fromList.out, new RegExp(`thing/${n}[\\s\\S]*Weight ${n} kg`))
  const file = join(home, 'things.tsv')
  await run('get', list, '--urls', '--out', file)
  const fromFile = await run('each', 'find Weight', '--from', file, '--limit', '2')
  assert.match(fromFile.out, /Weight 1 kg[\s\S]*Weight 2 kg/)
  assert.doesNotMatch(fromFile.out, /Weight 3 kg/)
  // The list is still the current tab's: the pages each opened are closed again.
  assert.match((await run('tabs')).out, /^\* \d+ +\S+\/things /m)
  await run('tab', `${base}/numbers`)
  assert.match((await run('each', 'find Weight', '--from', ref((await run('map')).out, /list of 3/))).out, /no addresses in \[\d+\] list/)
})

test('each runs steps on every record\'s page: a control named in them is that page\'s own, and the list stays the current tab', async () => {
  const list = ref((await run('tab', `${base}/things`)).out, /list of 3/)
  const out = (await run('each', "steps 'click \"Reveal\"; find Secret'", '--from', list)).out
  for (const n of [1, 2, 3]) assert.match(out, new RegExp(`thing/${n}[\\s\\S]*Secret ${n}`))
  assert.match((await run('tabs')).out, /^\* \d+ +\S+\/things /m)
})

test('query builds one table: the list read to its end, then each record\'s own page as labelled facts, and says how complete it is', async () => {
  const out = join(home, 'q.tsv')
  const r = await run('query', `from ${base}/shop all pages; follow; want Availability, Made`, '--out', out)
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /6 records, 5 columns/)
  assert.match(r.out, /list ended: no next link on the last page/)
  assert.match(r.out, /6 of 6 pages read, 0 failed/)
  const [head, ...rows] = readFileSync(out, 'utf8').trimEnd().split('\n')
  assert.match(head, /\tc3 Availability\tc4 Made\tc5 page$/)
  assert.equal(rows.length, 6)
  assert.match(rows[5], /^Item 6 →\t₹60\tIn stock \(30 available\)\t1960\t\S+\/item\/6$/)
  assert.doesNotMatch(rows.join(''), /Deals/)
  const over = await run('query', `from ${base}/shop all pages; follow; want Availability; where Availability > 20`)
  assert.match(over.out, /\(2 match Availability > 20\)/)
  const miss = await run('query', `from ${base}/shop; follow; want stock`)
  assert.equal(miss.code, 1)
  assert.match(miss.out, /no fact is labelled "stock"; the pages have: UPC, Availability, Made; the list's columns: c1 "Item 1 →", c2 "₹10"/)
  // A name that is neither a fact nor a column of the list does not stop the table: the list's own columns are in it.
  const some = await run('query', `from ${base}/shop; follow; want c2, Availability, Nope`)
  assert.equal(some.code, 0, some.out)
  assert.match(some.out, /not found: Nope/)
  assert.doesNotMatch(some.out, /not found: c2/)
  assert.match((await run('query', `from ${base}/shop; want Made`)).out, /want reads the pages follow goes to/)
})

test('a page whose main list goes on over more pages offers query, and a last page or a page with no list does not', async () => {
  assert.match((await run('tab', `${base}/shop`)).out, /query: the main list \(3 records\) goes on over more pages — query 'from \S+\/shop all pages; follow'/)
  // A way on named as paging controls are named, as get --all finds it, is as good as rel=next.
  assert.match((await run('tab', `${base}/more`)).out, /query: the main list/)
  assert.doesNotMatch((await run('tab', `${base}/shop?p=1`)).out, /query: /)
  assert.doesNotMatch((await run('tab', `${base}/form2`)).out, /query: /)
})

test('get reads a saved records file back: --where, --count, --group and --sort, inside steps too', async () => {
  const out = join(home, 'back.tsv')
  await run('get', ref((await run('tab', `${base}/pg?last=2&p=0`)).out, /list of \d+/), '--all', '--out', out)
  const cheap = await run('get', out, '--where', 'c2<500')
  assert.match(cheap.out, /12 records, 2 columns \(5 match c2<500\)/)
  assert.match(cheap.out, /Item 4\t₹400/)
  assert.doesNotMatch(cheap.out, /Item 5/)
  assert.match((await run('get', out, '--where', 'c1~item 1', '--count')).out, /3 of 12 records match c1~item 1/)
  assert.match((await run('get', out, '--group', 'c2', '--limit', '2')).out, /c2\tcount\n₹\d+\t1\n/)
  const both = await run('steps', `get ${out} --count; get ${out} --sort c2 --desc --limit 1`)
  assert.match(both.out, /12 of 12 records/)
  assert.match(both.out, /Item 11\t₹1100/)
  assert.match((await run('get', join(home, 'policy.json'))).out, /not a records file/)
  assert.match((await run('get', join(home, 'nothing.tsv'))).out, /no such file/)
  // The same on a list on the page.
  assert.match((await run('get', ref((await run('tab', `${base}/pg?last=2&p=1`)).out, /list of \d+/), '--where', 'c2>600', '--count')).out, /1 of 4 records match c2>600/)
})

test('find --in and read --lines read a saved text file back, inside steps too, with no page open', async () => {
  const file = join(home, 'pages.txt')
  writeFileSync(file, ['== https://a.test/1  200', 'Application: New', 'Stormwater permit', '== https://a.test/2  200', 'Sewage plant', 'Industrial stormwater PAG-03'].join('\n'))
  const found = await run('find', 'sewage|pag-03', '--in', file)
  assert.match(found.out, /2 lines with "sewage\|pag-03" in .*pages\.txt\n5: Sewage plant  @ https:\/\/a\.test\/2\n6: Industrial stormwater PAG-03  @ https:\/\/a\.test\/2/)
  assert.match((await run('read', file, '--lines', '2-3')).out, /pages\.txt lines 2–3 of 6\n2: Application: New\n3: Stormwater permit/)
  assert.match((await run('steps', `find stormwater --in ${file}; read ${file} --lines 5-6`)).out, /2 lines with "stormwater"[\s\S]*lines 5–6 of 6/)
  assert.match((await run('find', 'x', '--in', join(home, 'nothing.txt'))).out, /no such file/)
  assert.match((await run('read', file)).out, /--lines <from>-<to>/)
})

test('a page an action goes to is waited for as an opened page is, however slow its server', async () => {
  // Every page of this list takes 6 s to answer, far longer than settle waits after an action (2 s here).
  const first = await run('tab', `${base}/pg?last=1&p=0&ms=6000`)
  const next = await run('click', 'Older')
  assert.match(next.out, /p=1/)
  assert.match((await run('find', 'Item 4')).out, /Item 4/)
  await run('back')
  const all = await run('get', ref((await run('map')).out, /list of \d+/), '--all')
  assert.match(all.out, /8 records/)
  assert.match(all.out, /ended: no next link on the last page/)
  assert.ok(first.out)
})

test('get --all has a time limit for each page, not one for the whole list', async () => {
  // Six pages of 1.2 s each take longer than a read may (read.timeoutMs, 5 s here).
  const list = ref((await run('tab', `${base}/pg?last=5&p=0&ms=1200`)).out, /list of \d+/)
  const all = await run('get', list, '--all')
  assert.match(all.out, /24 records/)
  assert.match(all.out, /ended: no next link on the last page/)
})

test('get --all keeps what it collected when a page fails, and the same command carries on from there', async () => {
  const out = join(home, 'kept.tsv')
  const lines = () => readFileSync(out, 'utf8').trimEnd().split('\n')
  const list = ref((await run('tab', `${base}/pg?last=4&p=0&cover`)).out, /list of \d+/)
  const stopped = await run('get', list, '--all', '--out', out)
  assert.match(stopped.out, /12 records/)
  assert.match(stopped.out, /stopped: .*covered by.*; the same command carries on/)
  assert.equal(lines().length, 13)
  await run('click', 'Close')
  const carried = await run('get', ref((await run('map')).out, /list of \d+/), '--all', '--out', out)
  assert.match(carried.out, /20 records/)
  assert.match(carried.out, /ended: no next link on the last page/)
  assert.deepEqual(lines().slice(1).map(l => l.split('\t')[0]), Array.from({ length: 20 }, (_, i) => `Item ${i}`))
  assert.ok(!existsSync(`${out}.unfinished`))
})

test('controls can be named instead of numbered; new records under an unchanged map are named', async () => {
  await run('tab', `${base}/paged`)
  const all = await run('get', ref((await run('map')).out, /table of 30/))
  assert.match(all.out, /30 records, 2 columns\n/)
  assert.match(all.out, /ORD-29\tPaid$/m)
  const next = await run('click', 'next')
  assert.match(next.out, /new records in \[\d+\] table, settled: idle in \d+ ms\n\n\+ \[\d+\] button "Next" focused.*\n\n\[\d+\] table: 30 records, 2 columns\n\nc1 Order\tc2 Status\nORD-30\tPaid$/m)
  assert.doesNotMatch(next.out, /ORD-29/)
  const vague = await run('click', 'del')
  assert.equal(vague.code, 1)
  assert.match(vague.out, /2 controls are named "del"; use a ref: \[\d+\] button "Delete" · \[\d+\] button "Delete all"/)
  assert.match((await run('click', 'nothing here')).out, /nothing is named "nothing here"/)
})

test('a long list an action reveals is one line; find and read go in', async () => {
  await run('tab', `${base}/longmenu`)
  const open = await run('click', 'Language: Any')
  assert.ok(open.out.length < 2000, open.out.slice(0, 300))
  assert.match(open.out, /\+ \[(\d+)\] menu of 900: \[\d+\] menuitemradio "Language 0" {2}unchecked · .* …$/m)
  assert.match(open.out, /a long list is one line: find <text> or read <ref> goes in/)
  assert.match((await run('find', 'Language 899')).out, /\[\d+\] menuitemradio "Language 899"/)
  const region = (await run('read', open.out.match(/\[(\d+)\] menu of 900/)![1])).out
  assert.match(readFileSync(region.match(/saved (\S+\.txt)/)![1], 'utf8'), /"Language 899"/)
  // The map shows it the same way.
  assert.match((await run('map')).out, /\[\d+\] menu of 900: \[\d+\] menuitemradio "Language 0"/)
})

test('a page that refuses the browser says so, and how a person can clear it', async () => {
  assert.match((await run('tab', `${base}/refused`)).out, /\nblocked: the site refused this browser \(HTTP 403\)\. Do not solve or evade the check\. Try another normal way in first: .*If it stays blocked, a person can clear it: browser-layer show/)
  assert.doesNotMatch((await run('go', `${base}/longmenu`)).out, /blocked:/)
})

test('a daemon from another version (the CLI was updated) stops, and the next command starts a fresh one with the same tabs', async () => {
  await run('tab', `${base}/longmenu`)
  const before = (await run('tabs')).out.replace(/ used .*/g, '')
  process.env.BROWSER_LAYER_HOME = home
  const { socketPath } = await import('../src/client.js')
  const reply = await new Promise<string>((done, fail) => request({ socketPath: socketPath(), method: 'POST', path: '/' }, res => {
    let body = ''
    res.on('data', d => (body += d)).on('end', () => done(body))
  }).on('error', fail).end(JSON.stringify({ cmd: 'tabs', session: 'default', version: '0.0.0' })))
  assert.deepEqual(JSON.parse(reply), { ok: false, stale: true })
  assert.equal((await run('tabs')).out.replace(/ used .*/g, ''), before)
  assert.match((await run('tab', `${base}/longmenu`)).out, /"longmenu"/)
})

test('a page that stops answering does not stop the browser: the command says so, other tabs still work', async () => {
  await run('tab', `${base}/freeze`)
  const frozen = await run('click', 'Freeze')
  assert.match(frozen.out, /did not answer in 8 s/)
  assert.match((await run('tab', `${base.replace('127.0.0.1', 'localhost')}/longmenu`)).out, /"longmenu"/)
})

test('get --urls gives each record its links and pictures, each address once; plain get and reading leave them out', async () => {
  const list = (await run('tab', `${base}/products`)).out.match(/\[(\d+)\] list of 3/)![1]
  assert.doesNotMatch((await run('get', list)).out, /\/p\/1|\/img\//)
  const rows = (await run('get', list, '--urls')).out.split('\n').filter(l => /Lamp|Desk|Chair/.test(l))
  assert.match(rows[0], new RegExp(`→ ${base}/p/1\t.*${base}/img/1\.jpg`))
  assert.equal(rows[0].split(`${base}/p/1`).length, 2)
  assert.match(rows[1], new RegExp(`${base}/img/2\.jpg`))
  const file = join(mkdtempSync(join(tmpdir(), 'out-')), 'products.tsv')
  assert.match((await run('get', list, '--urls', '--out', file)).out, /saved .*products\.tsv: 3 records, \d+ columns/)
  assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, 4)
  assert.doesNotMatch(rows[2], /data:|\/img\//)
  assert.doesNotMatch((await run('read')).out, /img\/1\.jpg|\/p\/1/)
})

test('a saved records file holds text, and addresses with --urls, and no refs; answers about the page keep them', async () => {
  const list = (await run('tab', `${base}/products`)).out.match(/\[(\d+)\] list of 3/)![1]
  assert.match((await run('get', list)).out, /\[\d+\] link "Desk"/)
  const dir = mkdtempSync(join(tmpdir(), 'out-'))
  await run('get', list, '--out', join(dir, 'plain.tsv'))
  assert.doesNotMatch(readFileSync(join(dir, 'plain.tsv'), 'utf8'), /\[\d+\]|https?:/)
  assert.match(readFileSync(join(dir, 'plain.tsv'), 'utf8'), /^Lamp\t.*\n/m)
  await run('get', list, '--urls', '--out', join(dir, 'urls.tsv'))
  const withUrls = readFileSync(join(dir, 'urls.tsv'), 'utf8')
  assert.doesNotMatch(withUrls, /\[\d+\]/)
  assert.match(withUrls, new RegExp(`^Lamp → ${base}/p/1\t`, 'm'))
  await run('get', list, '--all', '--out', join(dir, 'all.tsv'))
  assert.doesNotMatch(readFileSync(join(dir, 'all.tsv'), 'utf8'), /\[\d+\]/)
  // The saved file is read back, and each goes to the addresses in it.
  assert.match((await run('get', join(dir, 'urls.tsv'), '--where', 'c5=₹7200')).out, /Desk → /)
})

test('images are not loaded until the agent allows them for a site', async () => {
  await run('tab', `${base}/pictured`)
  assert.match((await run('read')).out, /image missing/)
  assert.match((await run('allow', 'images')).out, /allowed images for http:\/\/127\.0\.0\.1:\d+ \(reload to load them\)/)
  await run('reload')
  assert.match((await run('read')).out, /image loaded/)
})

test('a whole-page screenshot taller than Chrome can capture stops at the limit and says so', async () => {
  await run('tab', `${base}/tall`)
  const file = join(mkdtempSync(join(tmpdir(), 'shot-')), 'tall.png')
  assert.match((await run('screenshot', file, '--full')).out, /saved .*tall\.png \(the first 16384 px of 30\d{3}\)/)
  assert.equal(readFileSync(file).readUInt32BE(20), 16384)
})

test('screenshot saves a PNG of the tab: the visible part, the whole page, or one region', async () => {
  const map = await run('tab', `${base}/longmenu`)
  const dir = mkdtempSync(join(tmpdir(), 'shot-'))
  const size = (file: string) => { const png = readFileSync(join(dir, file)); return [png.readUInt32BE(16), png.readUInt32BE(20)] }
  const shot = await run('screenshot', join(dir, 'a.png'))
  assert.equal(shot.out.trim(), `saved ${join(dir, 'a.png')}`)
  assert.equal(readFileSync(join(dir, 'a.png')).subarray(1, 4).toString(), 'PNG')
  assert.deepEqual(size('a.png'), [DEFAULTS['viewport.width'], DEFAULTS['viewport.height']])
  assert.equal((await run('screenshot', join(dir, 'b.png'), '--full')).code, 0)
  assert.ok(size('b.png')[1] > DEFAULTS['viewport.height'])
  // The button sits below 400 paragraphs, out of view: its picture is just its box.
  assert.equal((await run('screenshot', ref(map.out, /button "Language: Any"/), join(dir, 'c.png'))).code, 0)
  const [w, h] = size('c.png')
  assert.ok(w < 300 && h < 60, `${w}x${h}`)
  assert.match((await run('screenshot', '99999', join(dir, 'd.png'))).out, /\[99999\] is not on the page/)
  rmSync(dir, { recursive: true, force: true })
})

test('repeated cards without list markup are records; repeated paragraphs are not', async () => {
  // The page arrives with its main content, and the cards in it as the one line a list of records is.
  const map = await run('tab', `${base}/cards`)
  assert.match(map.out, /\[\d+\] main\n\[\d+\] list of 4: /)
  assert.doesNotMatch(map.out, /list of 5/)
  const cheap = await run('get', ref(map.out, /list of 4/), '--sort', 'c2', '--limit', '2')
  assert.match(cheap.out, /^c1\tc2\nAcer Aspire\t₹32,990\nDell 14\t₹41,500$/m)
  // The page reads as before: a detected collection does not turn cards into single lines.
  assert.match((await run('read')).out, /^### Acer Aspire\n₹32,990$/m)
})

test('reading never changes the page', async () => {
  await run('tab', `${base}/watch`)
  await run('read')
  const r = await run('read', '--full')
  assert.match(r.out, /mutations: 0/)
  assert.match(r.out, /\[\d+\] link "a link"/)
})

test('actions answer with what changed; a new page answers as an opened page does', async () => {
  const full = await openRead(`${base}/delta`)
  assert.match(full.out, /story 5/)
  const more = await run('click', ref(full.out, /button "More"/))
  assert.match(more.out, /lines gone, \d+ new, settled: idle in \d+ ms$/m)
  assert.match(more.out, /^\+ loaded more$/m)
  assert.doesNotMatch(more.out, /story 5/)
  assert.match((await run('read', '--full')).out, /story 5[\s\S]*loaded more/)
  const next = await run('click', ref(full.out, /link "next page"/))
  assert.match(next.out, /^tab \d+ .*\/page\/next/)
  // A page this small arrives whole.
  assert.match(next.out, /^page next$/m)
  assert.doesNotMatch(next.out, /opens a region/)
})

test('a pushState URL change keeps refs and answers with changes', async () => {
  const page = await run('tab', `${base}/spa`)
  const next = ref(page.out, /button "Next"/)
  const step = await run('click', next)
  assert.match(step.out, /\/spa\?step=2 .*lines gone/)
  assert.match(step.out, new RegExp(`^\\+ \\[${next}\\] button "Step 2"`, 'm'))
})

test('an open modal dialog is the whole view', async () => {
  const page = await openRead(`${base}/modal`)
  assert.match(page.out, /background text/)
  const open = await run('click', ref(page.out, /button "Open"/))
  assert.match(open.out, /dialog "Pick a city" — the page behind it is not available/)
  assert.match(open.out, /button "Delhi"/)
  assert.doesNotMatch(open.out, /background text|button "behind"/)
})

test('long views come in pages and every page is reachable', async () => {
  const first = await openRead(`${base}/long`)
  assert.match(first.out, /\(page 1 of (\d+)\)/)
  const total = Number(first.out.match(/\(page 1 of (\d+)\)/)![1])
  assert.ok(total >= 2)
  const last = await run('read', '--page', String(total))
  assert.match(last.out, /line 599 /)
  assert.doesNotMatch(last.out, /more below/)
  const past = await run('read', '--page', String(total + 1))
  assert.equal(past.code, 1)
  assert.match(past.out, /does not exist/)
})

test('a view longer than answer.fileChars is its head plus the whole text in a file', async () => {
  const first = await openRead(`${base}/long`)
  const file = first.out.match(/saved (\S+\.txt)/)![1]
  assert.equal(dirname(file), join(home, 'results'))
  assert.ok(first.out.length < DEFAULTS['answer.headChars'] + 1000, `${first.out.length} chars`)
  assert.match(first.out, /line 0 /)
  assert.doesNotMatch(first.out, /line 599 /)
  const whole = readFileSync(file, 'utf8').split('\n')
  assert.match(whole.join('\n'), /line 599 /)
  assert.match(first.out, new RegExp(`of ${whole.length}\\)`))
  // the lines after the head start where the answer says
  const next = Number(first.out.match(/sed -n (\d+),/)![1])
  assert.match(whole[next - 1], /^\[?.*line \d+ /)
  assert.match((await run('read', '--page', '2')).out, /\(page 2 of \d+\)/)
  assert.doesNotMatch((await openRead(`${base}/page/small`)).out, /saved/)
})

test('an eval over answer.maxChars answers with a head and a file holding the raw value', async () => {
  await run('tab', `${base}/page/small`)
  const small = await run('eval', '[1, 2]')
  assert.equal(small.out, '[1,2]\n')
  const text = await run('eval', "'x'.repeat(500000)")
  assert.ok(text.out.length < DEFAULTS['answer.headChars'] + 1000, `${text.out.length} chars`)
  const file = text.out.match(/saved (\S+\.txt)/)![1]
  assert.equal(dirname(file), join(home, 'results'))
  assert.equal(readFileSync(file, 'utf8'), JSON.stringify('x'.repeat(500000)))
  assert.match(text.out, /500002 chars/)
  assert.match(text.out, new RegExp(`tail -c \\+${DEFAULTS['answer.headChars'] + 1} ${file}`))
  const records = await run('eval', 'Array.from({ length: 4000 }, (_, i) => ({ id: i, name: `item ${i}` }))')
  const kept = records.out.match(/saved (\S+\.txt)/)![1]
  assert.equal(JSON.parse(readFileSync(kept, 'utf8')).length, 4000, 'the file is the value, so jq and JSON.parse work')
  assert.match(records.out, /jq/)
})

test('a call whose answer has lines over answer.maxChars is cut at a line and the file holds every line', async () => {
  await run('tab', `${base}/long`)
  const out = (await run('steps', 'read --page 2; read --page 3')).out.trimEnd()
  assert.ok(out.length < DEFAULTS['answer.headChars'] + 1000, `${out.length} chars`)
  assert.match(out, /^1\. read --page 2\n/)
  const file = out.match(/saved (\S+\.txt)/)![1]
  const whole = readFileSync(file, 'utf8').split('\n')
  assert.ok(whole.join('\n').length > DEFAULTS['answer.maxChars'])
  const next = Number(out.match(/sed -n (\d+),/)![1])
  assert.equal(whole.slice(0, next - 1).join('\n'), out.slice(0, out.lastIndexOf('\n')), 'the head is the file\'s lines before the one named')
  assert.match(whole[next - 1], /line \d+ x/)
  assert.doesNotMatch(out, /tail -c/)
})

test('result files are bounded by answer.keepFiles', async () => {
  await run('tab', `${base}/long`)
  for (let i = 0; i < DEFAULTS['answer.keepFiles'] + 3; i++) await run('read')
  assert.equal(readdirSync(join(home, 'results')).length, DEFAULTS['answer.keepFiles'])
})

test('a home dir deeper than the socket path limit still starts the daemon', async () => {
  mkdirSync(deepHome, { recursive: true })
  assert.equal((await runIn(deepHome, 'tab', `${base}/page/deep`)).code, 0)
  const r = await runIn(deepHome, 'read')
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /page deep/)
})

test('reads and acts inside same-origin and cross-origin iframes', async () => {
  await run('tab', `${base}/frames`)
  const all = await run('read')
  assert.match(all.out, /button "Same button"/)
  assert.match(all.out, /textbox "Card number"/)
  await run('type', ref(all.out, /textbox "Card number"/), '4242')
  const paid = await run('click', ref(all.out, /button "Pay"/))
  assert.match(paid.out, /paid 4242/)
  const same = await run('click', ref(all.out, /button "Same button"/))
  assert.match(same.out, /button "same clicked"/)
})

test('actions wait for a control to be ready, and say what blocks one', async () => {
  const page = await openRead(`${base}/ready`)
  const go = await run('click', ref(page.out, /button "Go"/))
  assert.match(go.out, /go clicked/)
  const wall = await run('click', ref(page.out, /button "Under the wall"/))
  assert.equal(wall.code, 1)
  assert.match(wall.out, /cannot act on \[\d+\]: covered by <div> "Cookie wall"/)
})

test('settle says why it stopped: idle, or the deadline on a page that never goes quiet', async () => {
  const page = await openRead(`${base}/busy`)
  const r = await run('click', ref(page.out, /button "Press"/))
  assert.match(r.out, /settled: deadline 2000 ms/)
  const quiet = await openRead(`${base}/mouse`)
  assert.match((await run('dblclick', ref(quiet.out, /button "Target"/))).out, /settled: idle in \d+ ms[\s\S]*double/)
  assert.match((await run('rightclick', ref(quiet.out, /button "Target"/))).out, /context menu/)
})

test('a picture still on its way does not hold settle: it cannot change the text', async () => {
  const page = await openRead(`${base}/slow-picture`)
  await run('allow', 'images')
  const r = await run('click', ref(page.out, /button "Add"/))
  assert.match(r.out, /added/)
  assert.doesNotMatch(r.out, /deadline/)
})

test('confirm and prompt wait for the agent, then the page continues', async () => {
  const page = await openRead(`${base}/dialogs`)
  const asked = await run('click', ref(page.out, /button "Delete"/))
  assert.match(asked.out, /a confirm dialog is open: "Delete it\?"/)
  assert.match((await run('dialog', 'accept')).out, /^deleted$/m)
  await run('click', ref(page.out, /button "Name"/))
  assert.match((await run('dialog', 'accept', 'Naman')).out, /hello Naman/)
  assert.match((await run('dialog', 'dismiss')).out, /no dialog is open/)
})

test('a pop-up opens as a tab in the same session and becomes current', async () => {
  const page = await openRead(`${base}/popup`)
  const r = await run('click', ref(page.out, /link "open help"/))
  assert.match(r.out, /opened tab \d+ \(a pop-up of tab \d+\); it is now current/)
  assert.match(r.out, /\/page\/popped/)
  assert.match((await run('read')).out, /page popped/)
})

test('downloads are saved and reported; uploads go through inputs and file choosers', async () => {
  const dl = await run('click', ref((await openRead(`${base}/download`)).out, /link "get file"/))
  const saved = dl.out.match(/downloaded (\S+) \(10 bytes\)/)
  assert.ok(saved, dl.out)
  assert.equal(readFileSync(saved[1], 'utf8'), 'hello file')
  const page = await openRead(`${base}/upload`)
  assert.equal((await run('upload', ref(page.out, /button "Resume"/), upload)).code, 0)
  assert.equal((await run('upload', ref(page.out, /button "Attach"/), upload)).code, 0)
  assert.match((await run('read')).out, /resume upload-test\.txt[\s\S]*attached upload-test\.txt/)
})

test('wait for text that is already on the page costs one read, not a settle and a second read', async () => {
  await run('tab', `${base}/page/a`)
  const timed = async (...args: string[]) => { const began = Date.now(); const r = await run(...args); return { ...r, ms: Date.now() - began } }
  const find = await timed('find', 'page a')
  const wait = await timed('wait', 'page a')
  assert.equal(wait.code, 0)
  assert.match(wait.out, /no visible change/)
  // The CLI's own start is in both; what is left is the daemon's work.
  assert.ok(wait.ms < find.ms + 300, `wait took ${wait.ms} ms, find ${find.ms} ms`)
})

test('scroll brings in lazily loaded rows; hover reveals a menu; wait and eval', async () => {
  await run('tab', `${base}/scroll`)
  assert.match((await run('scroll', 'bottom')).out, /^\+ row 2[0-4]$/m)
  const menu = await openRead(`${base}/hover`)
  assert.match((await run('hover', ref(menu.out, /button "Products"/))).out, /link "Laptops"/)
  await run('tab', `${base}/later`)
  assert.match((await run('wait', 'ready now')).out, /ready now|no visible change/)
  // wait matches as find does: letter case and runs of spaces do not matter.
  assert.equal((await run('wait', 'READY  now')).code, 0)
  assert.match((await run('eval', 'document.title')).out, /^"later"$/m)
  await run('go', `${base}/page/a`)
  await run('go', `${base}/page/b`)
  assert.match((await run('back')).out, /\/page\/a/)
  assert.match((await run('forward')).out, /\/page\/b/)
})

test('net lists the API the page used, hides trackers, and shows one request with secrets redacted', async () => {
  await openRead(`${base}/api`)
  const list = (await run('net')).out
  const item = list.match(/^#(\d+) +GET +200 +\/api\/items +application\/json$/m)
  assert.ok(item, list)
  assert.doesNotMatch(list, /collect|beacon-in/)
  assert.match((await run('net', '--all')).out, /\/collect\?event=view/)
  const one = (await run('net', 'show', item[1])).out
  assert.match(one, /authorization: <redacted>/)
  assert.doesNotMatch(one, /secret-token/)
  assert.match(one, /response body:\n\{"items":\["tea","coffee"\]\}/)
})

test('a result bigger than one answer goes whole to a file with --out; find pages through its matches', async () => {
  await run('tab', `${base}/longmenu`)
  const dir = mkdtempSync(join(tmpdir(), 'out-'))
  const read = await run('read')
  assert.match(read.out, /all saved .*results.*\.txt/)
  // Of a page longer than one answer the agent saw only the first part, so reading it again is never a diff.
  assert.match((await run('read')).out, /\(page 1 of \d+\)/)
  assert.match((await run('read', '--out', join(dir, 'page.txt'))).out, /^saved .*page\.txt: 4\d\d lines, \d+ chars$/m)
  assert.equal(readFileSync(join(dir, 'page.txt'), 'utf8').split('\n').filter(l => l.includes('A repository description')).length, 400)
  const find = (await run('find', 'repository description', '--page', '2')).out
  assert.match(find, /^400 lines with "repository description" \(21–40\)/)
  assert.match(find, /… more: browser-layer find repository description --page 3, or --out <file> for all 400/)
  assert.match((await run('find', 'repository description', '--out', join(dir, 'hits.txt'))).out, /saved .*hits\.txt: 400 lines/)
  assert.equal(readFileSync(join(dir, 'hits.txt'), 'utf8').trim().split('\n').length, 400)
})

test('--out answers with the start of what it saved, so the first look is not a turn of its own', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'out-'))
  await run('tab', `${base}/longmenu`)
  const big = (await run('read', '--out', join(dir, 'page.txt'))).out
  assert.match(big, /^saved .*page\.txt: 4\d\d lines/)
  assert.match(big, /A repository description/)
  assert.match(big, /\d+ more lines in the file/)
  assert.ok(big.length < DEFAULTS['answer.previewChars'] + 400, `the answer was ${big.length} chars`)
  await run('tab', `${base}/page/alpha`)
  const small = (await run('read', '--out', join(dir, 'small.txt'))).out
  assert.match(small, /page alpha/)
  assert.doesNotMatch(small, /more lines in the file/)
})

test('reading a page again answers with what changed since the last read; --full gives it all', async () => {
  await run('tab', `${base}/counter`)
  assert.match((await run('read')).out, /count 0/)
  assert.match((await run('read')).out, /— no change since your last read \(read --full shows it again\)/)
  await run('click', 'Add')
  const again = (await run('read')).out
  assert.match(again, /— \d+ lines? gone, \d+ new since your last read \(read --full shows it all\)/)
  assert.match(again, /^- count 0$/m)
  assert.match(again, /^\+ count 1$/m)
  assert.doesNotMatch(again, /stays the same/)
  assert.match((await run('read', '--full')).out, /stays the same[\s\S]*count 1/)
})

test('a ref from another tab never acts on the current one: refs are unique across the browser', async () => {
  const add = ref((await run('tab', `${base}/counter`)).out, /button "Add"/)
  await run('tab', `${base}/products`)
  assert.match((await run('click', add)).out, new RegExp(`\\[${add}\\] is not on the page`))
})

test('tab on a page already open switches to its tab; tabs lists them by last use', async () => {
  await run('stop')
  await run('tab', `${base}/counter`)
  await run('tab', `${base}/products`)
  const again = (await run('tab', `${base}/counter`)).out
  assert.match(again, /^tab 1 .*\/counter .* — already open here, so this is that tab \(reload loads it again\)/m)
  const list = (await run('tabs')).out.trim().split('\n')
  assert.equal(list.length, 2)
  assert.match(list[0], /^\* 1 .*\/counter .* used \d+ s ago$/)
  assert.match(list[1], /^  2 .*\/products .* used \d+ s ago$/)
})

test('a region already shown, unchanged, is one line on the next page; read --full and read <ref> still show it', async () => {
  await run('stop')
  const first = (await run('tab', `${base}/results/1`)).out
  const banner = ref(first, /banner/)
  assert.match(first, /link "Deals"[\s\S]*Free delivery/)
  const second = (await run('click', 'Next')).out
  assert.match(second, new RegExp(`\\[${banner}\\] banner — shown before, unchanged`))
  assert.doesNotMatch(second, /"Deals"/)
  assert.match(second, /Page 2/)
  // What an arrival gave, a read of the page does not send again.
  const read = (await run('read')).out
  assert.match(read, new RegExp(`\\[${banner}\\] banner — shown before, unchanged`))
  assert.match(read, /\[\d+\] main — shown before, unchanged/)
  assert.doesNotMatch(read, /Free delivery/)
  assert.match((await run('read', '--full')).out, /Free delivery/)
  assert.match((await run('read', banner)).out, /Free delivery/)
})

test('read --full on a page of a site already read folds its unchanged regions; the same page read again with --full shows all', async () => {
  await run('stop')
  const banner = ref((await run('tab', `${base}/results/1`)).out, /banner/)
  assert.match((await run('click', 'Next')).out, /Page 2/)
  const second = (await run('read', '--full')).out
  assert.match(second, new RegExp(`\\[${banner}\\] banner — shown before, unchanged`))
  assert.match(second, /\[\d+\] main — shown before, unchanged/)
  assert.doesNotMatch(second, /Free delivery/)
  assert.match((await run('read', '--full')).out, /Free delivery/)
})

test('records never take more than one page of an answer, even with --limit', async () => {
  const list = ref((await run('tab', `${base}/longrecords`)).out, /list of 40/)
  const out = (await run('get', list, '--limit', '40')).out
  assert.ok(out.length < 16000, `${out.length} chars`)
  assert.match(out, /… \d+ more records: --limit, --cols, or --out <file> for all/)
})

test('a number that is no ref here clicks the control with exactly that name', async () => {
  await run('tab', `${base}/years`)
  await run('click', '2023')
  assert.match((await run('read')).out, /picked 2023/)
  assert.match((await run('click', '9999')).out, /\[9999\] is not on the page/)
})

test('an element keeps its ref when the page re-renders it', async () => {
  const target = ref((await run('tab', `${base}/rerender`)).out, /button "Target"/)
  await run('click', 'Swap')
  await run('click', target)
  assert.match((await run('read')).out, /hit/)
})

test('the same element on the next page keeps its ref; one that is no longer unique does not', async () => {
  const first = (await run('tab', `${base}/results/1`)).out
  const next = ref(first, /link "Next"/), add = ref(first, /button "Add to cart"/)
  const second = (await run('click', next)).out
  assert.match(second, /results\/2/)
  assert.match(second, /navigation "Pagination" — shown before, unchanged/)
  assert.equal(ref((await run('map')).out, /link "Next"/), next)
  assert.match((await run('click', add)).out, new RegExp(`\\[${add}\\] is not on the page`))
})

test('columns that hold parts of the page are layout, not records; cards that hold a form are records', async () => {
  const map = (await run('tab', `${base}/shell`)).out
  assert.equal(map.match(/list of 3/g)?.length, 1)
  assert.match(map, /list of 3: ### Lamp/)
})

test('an API answer outlives the page that asked for it, and net save writes it whole', async () => {
  await openRead(`${base}/catalog`)
  const id = (await run('net')).out.match(/^#(\d+) +GET +200 +\/api\/catalog/m)![1]
  await run('go', `${base}/longmenu`)
  assert.match((await run('net', 'show', id)).out, /response body:\n\[\{"id":0,"name":"item 0"\}.*… \(\d+ more chars: browser-layer net save \d+ <file> writes it all\)/s)
  const file = join(mkdtempSync(join(tmpdir(), 'net-')), 'catalog.json')
  assert.match((await run('net', 'save', id, file)).out, new RegExp(`saved .*catalog\\.json \\(\\d+ bytes, application/json\\)`))
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).length, 500)
})

test('permissions are denied until allowed for the site; geolocation takes coordinates', async () => {
  const page = await openRead(`${base}/where`)
  const locate = ref(page.out, /button "Locate"/)
  assert.match((await run('click', locate)).out, /denied/)
  assert.match((await run('allow', 'geolocation', '19.07,72.87')).out, /allowed geolocation for http:\/\/127\.0\.0\.1:\d+ at 19\.07,72\.87/)
  assert.match((await run('click', locate)).out, /at 19\.07/)
})

test('a profile is a separate browser with its own tabs', async () => {
  await run('--profile', 'work', 'tab', `${base}/page/work`)
  assert.match((await run('--profile', 'work', 'tabs')).out, /page\/work/)
  assert.doesNotMatch((await run('tabs')).out, /page\/work/)
  await run('--profile', 'work', 'stop')
})

test('a session saved by a normal browser window on the agent profile carries into the agent browser', async () => {
  // What `browser-layer login` launches, headless here and quit through DevTools instead of by a person.
  const dir = mkdtempSync(join(tmpdir(), 'al-login-'))
  const found = await findBrowser()
  if ('error' in found) throw new Error(found.error)
  const chrome = spawn(found.path, [`--user-data-dir=${join(dir, 'profile')}`, ...PROFILE_FLAGS, '--no-first-run', '--no-default-browser-check', '--headless=new', '--remote-debugging-port=9335', `${base}/signin`], { stdio: 'ignore' })
  await new Promise(r => setTimeout(r, 2500))
  const { chromium } = await import('playwright-core')
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9335')
  await (await browser.newBrowserCDPSession()).send('Browser.close').catch(() => {})
  await new Promise(r => chrome.on('exit', r))
  await runIn(dir, 'tab', `${base}/who`)
  assert.match((await runIn(dir, 'read')).out, /who: signed in/)
  await runIn(dir, 'stop')
  rmSync(dir, { recursive: true, force: true })
})

test('switching the browser between visible and headless reopens every tab in its session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'al-show-'))
  await runIn(dir, 'tab', `${base}/page/one`)
  await runIn(dir, 'tab', `${base}/page/two`)
  await runIn(dir, '--session', 'b', 'tab', `${base}/page/three`)
  await runIn(dir, 'use', '1')
  // hide restarts headless; show would do the same with a window, which a test should not open.
  const r = await runIn(dir, 'hide')
  assert.match(r.out, /headless now\. Reopened:/)
  const tabs = (await runIn(dir, 'tabs')).out
  assert.match(tabs, /page\/two/)
  assert.match(tabs, /^\* \d+ +\S+\/page\/one/m)
  assert.match((await runIn(dir, '--session', 'b', 'tabs')).out, /page\/three/)
  await runIn(dir, 'stop')
  rmSync(dir, { recursive: true, force: true })
})

test('when the browser goes away (window closed, crash), the next command starts a fresh one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'al-gone-'))
  await runIn(dir, 'tab', `${base}/page/one`)
  // Quit this daemon's Chrome out from under it, as closing the last visible window does.
  await killByArgument(`user-data-dir=${join(dir, 'profile')}`)
  await new Promise(r => setTimeout(r, 1500))
  const again = await runIn(dir, 'tab', `${base}/page/two`)
  assert.equal(again.code, 0, again.out)
  assert.match((await runIn(dir, 'read')).out, /page two/)
  await runIn(dir, 'stop')
  rmSync(dir, { recursive: true, force: true })
})

test('controls say what they reveal and whether they react to hover, before any trigger', async () => {
  const out = (await openRead(`${base}/reveal`)).out
  assert.match(out, /button "Products" collapsed reveals: Laptops · Phones/)
  assert.match(out, /button "Shipping" collapsed reveals: Ships in 2 days, free over ₹500/)
  assert.match(out, /button "Deals" reacts to hover/)
  assert.match(out, /button "Inline hover" reacts to hover/)
  assert.doesNotMatch(out, /button "Plain" reacts/)
})

test('text drawn on a canvas reads as lines, and text painted over is forgotten', async () => {
  const map = (await run('tab', `${base}/canvas`)).out
  assert.match(map, /\[\d+\] canvas: 2 lines — Name · Price …/)
  const out = (await run('read')).out
  assert.match(out, /^Name · Price\nTea · ₹40$/m)
  assert.doesNotMatch(out, /stale/)
  const rows = await run('get', ref(map, /canvas: 2 lines/), '--sort', 'c1', '--desc')
  assert.match(rows.out, /canvas: 2 records, 2 columns/)
  assert.match(rows.out, /^c1\tc2\nTea\t₹40\nName\tPrice$/m)
})

test('explore opens every declared menu, reads it, closes it, and never runs a command', async () => {
  const map = (await run('tab', `${base}/menus`)).out
  assert.match(map, /closed menus and pop-ups: 2 \(explore lists them\)/)
  const out = (await run('explore')).out
  assert.match(out, /2 declared menus and pop-ups, each opened, read and closed/)
  assert.match(out, /^\[\d+\] File ▸ New · Download ▸ · Print$/m)
  assert.match(out, /^\[\d+\] File > Download ▸ CSV · PDF$/m)
  assert.match(out, /^\[\d+\] Edit ▸ Undo · Redo$/m)
  const after = (await run('read')).out
  assert.match(after, /nothing done/)
  assert.doesNotMatch(after, /menuitem/)
  assert.match((await run('menu', 'File > Download > CSV')).out, /did CSV/)
})

test('check and uncheck set a state; submit submits; --keys sends key events', async () => {
  const page = await openRead(`${base}/form2`)
  const agree = ref(page.out, /checkbox "Agree"/)
  await run('check', agree)
  await run('check', agree)
  assert.match((await run('read')).out, /checkbox "Agree"(?: \w+)* checked\b/)
  await run('uncheck', agree)
  assert.match((await run('read')).out, /checkbox "Agree"(?: \w+)* unchecked\b/)
  await run('check', ref(page.out, /checkbox "Newsletter"/))
  assert.match((await run('read')).out, /checkbox "Newsletter"(?: \w+)* checked\b/)
  const query = ref(page.out, /textbox "Query"/)
  await run('type', query, 'tea')
  assert.match((await run('submit', query)).out, /submitted tea/)
  const keys = ref(page.out, /textbox "Keys"/)
  await run('type', keys, 'abc')
  assert.match((await run('find', 'keydowns')).out, /keydowns: 0/)
  await run('type', keys, 'abc', '--keys')
  // A Backspace to clear the field, then one key per character, as a person replacing the text.
  assert.match((await run('find', 'keydowns')).out, /keydowns: 4/)
  assert.match((await run('find', 'no such words')).out, /is not on the page/)
})

test('drag works for HTML drag and drop and for pointer-based drags', async () => {
  const page = await openRead(`${base}/drag`)
  assert.match((await run('drag', ref(page.out, /button "Card A"/), ref(page.out, /region "Done"/))).out, /dropped card A/)
  assert.match((await run('drag', ref(page.out, /button "Card B"/), ref(page.out, /region "Later"/))).out, /moved card B/)
})

test('cookies list names without values and can be cleared; storage is listed and cleared', async () => {
  await openRead(`${base}/signin`)
  const jar = (await run('cookies', '127.0.0.1')).out
  assert.match(jar, /127\.0\.0\.1 {2}sid {2}\/ {2}until \d{4}-\d\d-\d\d/)
  assert.doesNotMatch(jar, /signed-in/)
  await run('cookies', 'clear', '127.0.0.1')
  assert.match((await openRead(`${base}/who`)).out, /who: anonymous/)
  await openRead(`${base}/store`)
  assert.match((await run('storage', 'local')).out, /^theme = dark$/m)
  assert.match((await run('storage', 'session')).out, /^step = 2$/m)
  await run('storage', 'local', 'clear')
  assert.match((await run('storage', 'local')).out, /localStorage is empty/)
})

test('a page that asks before it is left waits for the agent', async () => {
  const page = await openRead(`${base}/leave`)
  await run('type', ref(page.out, /textbox "Draft"/), 'unsaved')
  assert.match((await run('go', `${base}/page/after`)).out, /a beforeunload dialog is open/)
  assert.match((await run('dialog', 'accept')).out, /\/page\/after/)
})

test('a standing long-poll channel does not hold settle; requests the action starts still do', async () => {
  const page = await openRead(`${base}/channel`)
  const quick = await run('click', ref(page.out, /button "Quick"/))
  assert.match(quick.out, /settled: idle in \d+ ms/)
  assert.match(quick.out, /clicked/)
  const load = await run('click', ref(page.out, /button "Load"/))
  assert.match(load.out, /settled: idle in \d+ ms/)
  assert.match(load.out, /loaded slow data/)
})

test('elements made clickable only by a script, or put in the tab order, get refs; wrappers and root listeners do not', async () => {
  const page = await openRead(`${base}/clicky`)
  assert.match(page.out, /clickable "Open report"/)
  assert.match(page.out, /clickable "Inline one"/)
  assert.match(page.out, /button "Real button"/)
  assert.doesNotMatch(page.out, /clickable "Real button"|clickable "Delegated"|clickable "Skipped one"/)
  assert.match(page.out, /clickable "Keyboard one"/)
  assert.match((await run('click', ref(page.out, /clickable "Open report"/))).out, /report opened/)
})

test('a box the page marks as clickable (cursor: pointer) gets a ref beside the controls inside it, and a click lands on the box, not on a control over its center', async () => {
  const page = await openRead(`${base}/card`)
  assert.match(page.out, /\[\d+\] clickable .*Pranay Prateek, You: Hey Pranay/)
  assert.doesNotMatch(page.out, /clickable "Pranay/)
  assert.match(page.out, /button "Options"/)
  await run('click', ref(page.out, /clickable .*Karim Rahme/))
  assert.match((await run('read')).out, /thread karim/)
  await run('click', ref(page.out, /clickable .*Pranay Prateek/))
  assert.match((await run('read')).out, /thread pranay/)
})

test('find says which closed part holds the text when it is not shown, and finds it once that part is open', async () => {
  await openRead(`${base}/accordion`)
  assert.match((await run('find', 'comment matrix')).out, /not on the page — inside the closed part "Second Submission": click it, then find again/)
  assert.equal((await run('find', 'no such words')).out.trim(), '"no such words" is not on the page')
  await run('click', 'Second Submission')
  assert.match((await run('find', 'comment matrix', '--urls')).out, /Comment Matrix.*matrix\.pdf/)
})

test('a link or form whose address is not a valid URL does not stop the page from reading', async () => {
  const out = (await run('open', `${base}/badlink`)).out
  assert.match(out, /Still readable\./)
  assert.match(out, /link "broken"/)
  assert.match(out, /link "About"/)
  await run('tab', `${base}/badlink`)
  const live = (await run('read', '--full')).out
  assert.match(live, /Still readable\./)
  assert.match(live, /link "broken"/)
})

test('open answers JSON compactly, says what it cut, and writes it all with --out', async () => {
  const shown = (await run('open', `${base}/api/catalog`)).out
  assert.match(shown, /^\[\{"id":0,"name":"item 0"\},\{"id":1/m)
  assert.match(shown, /… \d+ more chars: --out <file> writes it all$/m)
  const file = join(mkdtempSync(join(tmpdir(), 'open-')), 'catalog.json')
  assert.match((await run('open', `${base}/api/catalog`, '--out', file)).out, /^saved .*catalog\.json: \d+ chars$/m)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).length, 500)
})

test('a static page reads the same over plain HTTP and in a live tab: same roles and names', async () => {
  const controls = (out: string) => [...out.matchAll(/\[\d+\] ([a-z]+)(?: "([^"]*)")?/g)].map(m => `${m[1]} ${m[2] ?? ''}`).sort()
  const fast = controls((await run('open', `${base}/parity`)).out)
  // The whole page as text: an arrival answer and a read share the page between them, a saved read is all of it.
  await run('tab', `${base}/parity`)
  await run('read', '--out', join(home, 'parity.txt'))
  const live = controls(readFileSync(join(home, 'parity.txt'), 'utf8'))
  assert.ok(fast.length >= 12, fast.join('\n'))
  assert.deepEqual(fast, live)
})

test('stale refs and missing tabs fail with a clear message', async () => {
  const none = await run('--session', 'empty', 'read')
  assert.equal(none.code, 1)
  assert.match(none.out, /no live tab in session "empty"/)
  await run('tab', `${base}/page/x`)
  const r = await run('click', '9999')
  assert.equal(r.code, 1)
  assert.match(r.out, /\[9999\] is not on the page/)
})

test('another site\'s requests do not hold a page; the site\'s own data call does', async () => {
  const t0 = Date.now()
  await run('tab', `${base}/thirdparty`)
  assert.match((await run('read')).out, /own data: slow data/)
  assert.ok(Date.now() - t0 < 6000, `took ${Date.now() - t0} ms`)
})

test('too many requests (429) waits as the site asks and loads the page again', async () => {
  const r = await run('tab', `${base}/busy-site`)
  assert.match(r.out, /HTTP 429\); loaded again after 1 s/)
  assert.match((await run('read')).out, /served after the wait/)
})

test('text already in the page but shown a moment later is waited for', async () => {
  await run('tab', `${base}/shown-late`)
  assert.match((await run('read')).out, /Result 59/)
})

test('a document whose end is slow to arrive is read as far as it got', async () => {
  const r = await run('tab', `${base}/slowdoc`)
  assert.match(r.out, /settled: still loading after 2 s/)
  assert.match((await run('read')).out, /first part/)
})

test('a page with nothing drawn yet says it may still be loading; a page with only a form does not', async () => {
  const blank = await run('tab', `${base}/draws-late`)
  assert.match(blank.out, /no content yet: the page may still be loading; read again/)
  // One that draws a moment after it went quiet is read again here, not by the agent in another call.
  const soon = await run('tab', `${base}/draws-soon`)
  assert.doesNotMatch(soon.out, /no content yet/)
  assert.match(soon.out, /^Drawn soon$/m)
  assert.doesNotMatch((await run('tab', `${base}/form2`)).out, /still be loading/)
})

test('steps runs several commands in one call: actions in one line, reads and the last in full', async () => {
  await run('tab', `${base}/form2`)
  const r = await run('steps', 'type Query "hello there"; press Enter; find submitted')
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /^1\. type Query "hello there"  → tab \d+ /m)
  assert.match(r.out, /^2\. press Enter  → tab \d+ /m)
  assert.match(r.out, /^3\. find submitted\n1 lines with "submitted"\n\nsubmitted hello there/m)
  const stop = await run('steps', 'click 99999; find submitted')
  assert.equal(stop.code, 1)
  assert.match(stop.out, /1\. click 99999  → error: \[99999\] is not on the page/)
  assert.match(stop.out, /stopped at step 1 of 2; the page now:/)
  assert.doesNotMatch(stop.out, /2\. find/)
})

test('a covered control names what covers it and the buttons that answer it', async () => {
  await run('tab', `${base}/banner`)
  const r = await run('click', 'Behind')
  assert.equal(r.code, 1)
  assert.match(r.out, /covered by <\w+> "We use cookies[^"]*"; its controls: "Reject all" · "Accept all" \(click one by name, then this again\)/)
  assert.match((await run('steps', 'click "Reject all"; click Behind')).out, /reached/)
})

test('a page arrives with its main content when that is short, and with a summary of it when it is long', async () => {
  const short = await run('tab', `${base}/article`)
  assert.match(short.out, /\[\d+\] main\n#+ Field notes\n[\s\S]*The survey found 1,284 nests\.\n\[\d+\] link "Next entry"/)
  // A page this small arrives whole: its menu too is given as it reads.
  assert.match(short.out, /\[\d+\] navigation "Site"\n\[\d+\] link "Home" \[\d+\] link "About"/)
  // What the agent was given is not sent again when it reads the page; the map, when it asks for it, is the map.
  assert.match((await run('read')).out, /\[\d+\] main — shown before, unchanged/)
  assert.match((await run('map')).out, /\[\d+\] main\n  headings: Field notes\n  links: \[\d+\] link "Next entry"/)
  const long = await run('tab', `${base}/article?long`)
  assert.match(long.out, /\[\d+\] main\n  headings: Field notes\n  links: \[\d+\] link "Next entry"\n  text: \d+ chars/)
  assert.doesNotMatch(long.out, /1,284 nests/)
})

test('an action that fails answers with what changed on the page, so the agent need not look', async () => {
  const old = ref((await run('tab', `${base}/replaced`)).out, /button "Old offer"/)
  await run('eval', 'await new Promise(r => setTimeout(r, 1800))')
  const failed = await run('click', old)
  assert.equal(failed.code, 1)
  assert.match(failed.out, new RegExp(`error: \\[${old}\\] is not on the page`))
  assert.match(failed.out, /the page now:[\s\S]*\[\d+\] button "New offer"[\s\S]*Prices updated/)
  // A failure that changed nothing says nothing more.
  await run('tab', `${base}/banner`)
  assert.doesNotMatch((await run('click', 'Behind')).out, /the page now/)
})

test('a name two controls share means the one the command can act on: a box to check, a field to type in', async () => {
  await run('tab', `${base}/shared`)
  assert.match((await run('check', 'Terms')).out, /terms true/)
  assert.match((await run('type', 'Email', 'a@b.test')).out, /email a@b\.test/)
  // A box whose name only contains the word is still what check means, not the link named exactly that.
  assert.match((await run('check', 'Offers')).out, /offers true/)
  // A click can act on either, so it still asks which.
  assert.match((await run('click', 'Terms')).out, /2 controls are named "Terms"; use a ref/)
})

test('a control under its own label is clicked through the label, as a person clicks it', async () => {
  await run('tab', `${base}/styled`)
  const r = await run('check', 'Recalls')
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /recalls true/)
})

test('a page an action navigates to is read once its document has arrived, not while it waits on a script', async () => {
  await run('tab', `${base}/next`)
  const r = await run('click', 'Open the report')
  assert.doesNotMatch(r.out, /no content yet/)
  assert.match(r.out, /Quarterly report/)
})

test('a page that arrives with its content hidden is waited on past the deadline, until it shows', async () => {
  const r = await run('tab', `${base}/hidden-busy`)
  assert.match(r.out, /settled: shown after \d+ ms/)
  assert.match((await run('read')).out, /Result 59/)
})

test('find --urls gives each link its address; plain find leaves it out', async () => {
  await run('tab', `${base}/view`)
  assert.match((await run('find', 'About us', '--urls')).out, new RegExp(`link "About us" → ${base}/about`))
  assert.doesNotMatch((await run('find', 'About us')).out, /"About us" →/)
})

test('typing says when the field holds something else, and when Enter did nothing', async () => {
  await run('tab', `${base}/fields`)
  assert.match((await run('type', 'Code', 'abc')).out, /note: \[\d+\] holds "ABC", not what was typed/)
  assert.match((await run('type', 'Loose', 'x', '--enter')).out, /note: Enter changed nothing on the page/)
})

test('pick opens a custom dropdown and chooses its option by name', async () => {
  await run('tab', `${base}/combo`)
  assert.match((await run('pick', 'Plan', 'Pro')).out, /plan Pro/)
  const none = await run('pick', 'Plan', 'Gold')
  assert.equal(none.code, 1)
  assert.match(none.out, /no option "Gold"; options: Free \| Pro \| Team/)
})

test('a ref the page re-rendered acts on the new element without looking again', async () => {
  await run('tab', `${base}/rerender`)
  const page = await run('read', '--full')
  const target = ref(page.out, /button "Target"/)
  await run('click', ref(page.out, /button "Swap"/))
  assert.match((await run('click', target)).out, /hit/)
})

test('an action the page re-renders around answers with the map, listing what opened; pick leaves it open', async () => {
  await run('tab', `${base}/relabel`)
  const r = await run('click', 'Trip')
  assert.match(r.out, /— it opened what is below; \[\d+\] list, \[\d+\] list changed too/)
  assert.match(r.out, /^\+ \[\d+\] option "One way"$/m)
  assert.doesNotMatch(r.out, /records|City image/)
  assert.match((await run('pick', 'Trip', 'One way')).out, /trip One way/)
})

test('a date picker\'s labelled days are controls to click by name; a data grid\'s cells stay content', async () => {
  const page = await run('tab', `${base}/datepicker`)
  assert.doesNotMatch(page.out, /gridcell "Asha"|gridcell "91"/)
  const open = await run('click', 'Date of birth')
  assert.match(open.out, /\[\d+\] gridcell "Choose March 15th, 1998"/)
  assert.match((await run('click', 'March 15th')).out, /picked 15/)
})

test('results a page loads from another site\'s API as it arrives are waited for', async () => {
  // In one call, so nothing between the page's arrival and the look at it gives the API time it was not waited for.
  assert.match((await run('steps', `tab ${base}/listing; find "results:"`)).out, /results: slow data/)
})

// A Chrome a person already uses, with one tab of theirs open and remote debugging on; `attached` runs a command in a
// daemon attached to it, under its own home.
async function inPersonsChrome(theirs: string, body: (port: string, attached: (...args: string[]) => Promise<{ code: number; out: string }>, mine: string) => Promise<void>) {
  const found = await findBrowser()
  assert.ok(!('error' in found))
  const profile = mkdtempSync(join(tmpdir(), 'own-'))
  const mine = mkdtempSync(join(tmpdir(), 'at-'))
  spawn(found.path, [`--user-data-dir=${profile}`, ...PROFILE_FLAGS, '--headless=new', '--remote-debugging-port=0', '--no-first-run', theirs], { stdio: 'ignore' }).unref()
  try {
    // Chrome writes the port it picked to DevToolsActivePort, in its profile directory.
    let port = ''
    for (let i = 0; i < 100 && !port; i++) {
      await new Promise(r => setTimeout(r, 150))
      port = existsSync(join(profile, 'DevToolsActivePort')) ? readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0] : ''
    }
    assert.ok(port, 'the browser never wrote its debugging port')
    await body(port, (...args) => runIn(mine, '--attach', port, ...args), mine)
  } finally {
    await killByArgument(profile)
    await new Promise(r => setTimeout(r, 500))
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
    rmSync(mine, { recursive: true, force: true })
  }
}

const pagesOf = async (port: string) => (await (await fetch(`http://127.0.0.1:${port}/json`)).json() as { type: string; url: string }[]).filter(t => t.type === 'page').map(t => t.url)

test("attached to a person's own Chrome: it works in tabs of its own, leaves theirs, copies no cookies, and stop leaves the browser running", () => inPersonsChrome(`${base}/theirs`, async (port, attached, mine) => {
  // Tabs a daemon kept (from a launched browser) are not reopened in a person's Chrome.
  mkdirSync(join(mine, 'attached'), { recursive: true })
  writeFileSync(join(mine, 'attached', 'kept.json'), JSON.stringify({ next: 5, sessions: { default: { tabs: [{ id: 4, url: `${base}/restored`, used: 0 }], current: 4 } } }))
  assert.match((await attached('tab', `${base}/longmenu`)).out, /"longmenu"/)
  const tabs = (await attached('tabs')).out
  assert.match(tabs, /\/longmenu/)
  assert.doesNotMatch(tabs, /\/theirs|\/restored/)
  assert.ok(!(await pagesOf(port)).some(u => u.endsWith('/restored')), 'a tab was opened that nobody asked for')
  assert.match((await attached('allow', 'geolocation', '1,2')).out, /cannot change a person's own browser/)
  assert.equal(existsSync(join(mine, 'attached', 'cookies.json')), false)
  await attached('stop')
  const open = await pagesOf(port)
  assert.ok(open.some(u => u.endsWith('/theirs')), `their tab is gone: ${open}`)
  assert.ok(!open.some(u => u.endsWith('/longmenu')), `the agent's tab was left behind: ${open}`)
}))

test("attached, `adopt` lists the person's tabs and takes one; the tab is theirs still: close and stop leave it open", () => inPersonsChrome(`${base}/view`, async (port, attached) => {
  assert.match((await attached('tabs')).out, /no live tabs/)
  const listed = (await attached('adopt')).out
  assert.match(listed, /1  .*\/view/)
  assert.match((await attached('adopt', '1')).out, /view/)
  assert.match((await attached('tabs')).out, /\/view/)
  assert.match((await attached('read')).out, /\S/)
  assert.equal((await attached('adopt')).out.trim(), 'no other tabs open in this browser')
  await attached('close')
  assert.ok((await pagesOf(port)).some(u => u.endsWith('/view')), 'close shut the person\'s own tab')
  assert.match((await attached('adopt', '1')).out, /view/)
  await attached('stop')
  assert.ok((await pagesOf(port)).some(u => u.endsWith('/view')), 'stop shut the person\'s own tab')
}))

// Runs an expression in the person's tab over its own debugging socket, as anything else on their machine could.
async function inTheirTab(port: string, expression: string, ms = 5000): Promise<unknown> {
  const [tab] = (await (await fetch(`http://127.0.0.1:${port}/json`)).json() as { type: string; webSocketDebuggerUrl: string }[]).filter(t => t.type === 'page')
  const ws = new WebSocket(tab.webSocketDebuggerUrl)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.close(); reject(new Error(`the tab did not answer in ${ms} ms`)) }, ms)
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }))
    ws.onmessage = e => { const m = JSON.parse(String(e.data)); if (m.id === 1) { clearTimeout(timer); ws.close(); resolve(m.result.result.value) } }
  })
}

test("an adopted tab is not changed for the person: its pictures load, and once it is let go its dialogs are not held", () => inPersonsChrome(`${base}/pictured`, async (port, attached) => {
  await attached('adopt', '1')
  // Reloaded while adopted: blocking pictures would make this "image missing".
  await attached('reload')
  assert.match((await attached('read')).out, /image loaded/)
  assert.equal(await inTheirTab(port, 'document.getElementById("p").textContent'), 'image loaded')
  await attached('close')
  assert.equal(await inTheirTab(port, "alert('hello'); 'answered'"), 'answered')
}))

test('without --attach, adopt says it is for a person\'s own Chrome', async () => {
  const r = await run('adopt')
  assert.match(r.out, /adopt is for an attached browser/)
})

test('an action that gives the same answer as the same call a moment ago says so', async () => {
  await run('tab', `${base}/view`)
  const first = await run('press', 'Escape')
  assert.doesNotMatch(first.out, /same call/)
  const again = await run('press', 'Escape')
  assert.match(again.out, /note: the same call gave this same answer 1 call ago/)
})

test('date and time inputs, an editing host and a hover target are controls with refs; typing sets them', async () => {
  const map = (await run('tab', `${base}/controls`)).out
  const date = ref(map, /date "Day"/)
  const time = ref(map, /time "At"/)
  assert.match(map, /textbox .*Click here and start typing/)
  const hover = ref(map, /clickable "Hover over me"/)
  await run('type', date, '2026-11-05')
  await run('type', time, '14:30')
  await run('type', ref(map, /textbox/), 'banana')
  assert.equal((await run('eval', "document.getElementById('d').value")).out.trim(), '"2026-11-05"')
  assert.equal((await run('eval', "document.getElementById('t').value")).out.trim(), '"14:30"')
  assert.match((await run('eval', "document.getElementById('ce').innerText")).out, /banana/)
  assert.match((await run('hover', hover)).out, /Nice hovering!/)
})

test('a range input is set as a whole, and pick on a multiple select adds to the selection', async () => {
  const map = (await run('tab', `${base}/controls`)).out
  await run('type', ref(map, /slider "Volume"/), '100')
  assert.equal((await run('eval', "document.getElementById('r').value")).out.trim(), '"100"')
  const fruit = ref(map, /listbox "Fruit"/)
  await run('pick', fruit, 'Apple')
  await run('pick', fruit, 'Banana')
  assert.equal((await run('eval', "[...document.getElementById('m').selectedOptions].map(o => o.text).join()")).out.trim(), '"Apple,Banana"')
})

test('an element that scrolls has a ref, and scroll acts on it', async () => {
  const map = (await run('tab', `${base}/controls`)).out
  const terms = ref(map, /scrollable/)
  assert.match((await run('click', 'I accept')).out, /disabled/)
  await run('scroll', terms, 'bottom')
  assert.doesNotMatch((await run('click', 'I accept')).out, /disabled/)
})

test('each loads pages together, runs one read on each, answers per page, and closes the tabs it opened', async () => {
  await run('tab', `${base}/view`)
  const urls = ['a', 'b', 'c'].map(s => `${base}/lag/${s}`)
  const t0 = Date.now()
  const out = await run('each', 'find lagged', ...urls)
  assert.ok(Date.now() - t0 < 2.5 * 2500, 'the pages load at the same time, not one after another')
  assert.equal(out.code, 0, out.out)
  for (const s of ['a', 'b', 'c']) assert.match(out.out, new RegExp(`/lag/${s}  "lag"[\\s\\S]*?lagged /lag/${s}`))
  const tabs = (await run('tabs')).out
  assert.match(tabs, /\/view/)
  assert.doesNotMatch(tabs, /\/lag\//)
  assert.match((await run('each', 'find nothing-here', urls[0])).out, /is not on the page/)
  const action = await run('each', 'click 1', urls[0])
  assert.equal(action.code, 1)
  assert.match(action.out, /each only reads/)
})

test('each runs a bounded number of pages at once, writes the bulk form to --out, and a failed page is an entry, not the end', async () => {
  const urls = [...['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(s => `${base}/lag/${s}`), 'http://localhost:1/none']
  const file = join(home, 'each.out')
  const t0 = Date.now()
  const out = await run('each', '--out', file, 'find lagged', ...urls)
  const took = Date.now() - t0
  assert.equal(out.code, 0, out.out)
  assert.ok(took > 2.5 * 2500, `only three pages load at a time, so seven take several waves (${took} ms)`)
  assert.match(out.out, new RegExp(`^each: 8 pages, 1 failed, saved ${file}\\nfailed:\\n  http://localhost:1/none — `))
  assert.match(out.out, new RegExp(`${urls[2]}  "lag" · \\d+ lines, \\d+ chars · line \\d+\\n`))
  assert.match(out.out, /find "== http" --in /)
  const lines = readFileSync(file, 'utf8').trim().split('\n')
  const headers = lines.filter(l => l.startsWith('== '))
  assert.deepEqual(headers.map(l => l.split('  ')[0]), urls.map(u => `== ${u}`))
  assert.match(headers[7], /  error: /)
  const hits = lines.filter(l => l.includes('lagged /lag/c'))
  assert.equal(hits.length, 1, 'a search returns the line, not the page')
  assert.doesNotMatch((await run('tabs')).out, /\/lag\//)
})

const headersOf = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(l => l.startsWith('== ')) : [])
const readOf = (file: string) => headersOf(file).filter(l => !/  (error: |HTTP \d)/.test(l)).map(l => l.split('  ')[0].slice(3))

test('each --out has the pages already read while the call is still running, and nothing beside it once it ends', async () => {
  const urls = ['p', 'q', 'r', 's', 't', 'u', 'v'].map(s => `${base}/lag/${s}`)
  const file = join(home, 'each-live.out')
  rmSync(file, { force: true })
  const call = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'each', '--out', file, 'find lagged', ...urls], { env: { ...process.env, BROWSER_LAYER_HOME: home } })
  let ended = false
  call.on('exit', () => (ended = true))
  for (let i = 0; i < 100 && !readOf(file).length; i++) await new Promise(r => setTimeout(r, 200))
  assert.ok(!ended, 'the first pages are in the file before the call is over')
  assert.ok(readOf(file).length >= 1)
  await new Promise(r => call.on('exit', r))
  assert.deepEqual(readOf(file), urls)
  assert.ok(!existsSync(`${file}.unfinished`))
})

test('each --out cut short by the browser dying keeps the pages read, and the same command fetches only the rest', async () => {
  const urls = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(s => `${base}/lag/k${s}`)
  const whole = join(home, 'each-whole.out')
  await run('each', '--out', whole, 'find lagged', ...urls)
  const dir = mkdtempSync(join(tmpdir(), 'al-each-'))
  copyFileSync(join(home, 'policy.json'), join(dir, 'policy.json'))
  const file = join(dir, 'cut.out')
  for (const u of urls) delete lagHits[u.slice(base.length)]
  const call = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'each', '--out', file, 'find lagged', ...urls], { env: { ...process.env, BROWSER_LAYER_HOME: dir } })
  for (let i = 0; i < 100 && !readOf(file).length; i++) await new Promise(r => setTimeout(r, 200))
  await killByArgument(`user-data-dir=${join(dir, 'profile')}`)
  await new Promise(r => call.on('exit', r))
  const first = readOf(file)
  assert.ok(first.length > 0 && first.length < urls.length, `some pages were read: ${first.length}`)
  assert.ok(existsSync(`${file}.unfinished`))
  for (const u of urls) delete lagHits[u.slice(base.length)]
  const again = await runIn(dir, 'each', '--out', file, 'find lagged', ...urls)
  assert.match(again.out, new RegExp(`^each: 8 pages, 0 failed, ${first.length} kept from the file, saved `))
  for (const u of first) assert.equal(lagHits[u.slice(base.length)], undefined, `${u} was not fetched again`)
  assert.equal(readFileSync(file, 'utf8'), readFileSync(whole, 'utf8'))
  assert.ok(!existsSync(`${file}.unfinished`))
  await runIn(dir, 'stop')
  rmSync(dir, { recursive: true, force: true })
})

test('an each --out file is carried on only by the same command: another one replaces it', async () => {
  const file = join(home, 'each-other.out')
  const urls = ['x', 'y'].map(s => `${base}/lag/${s}`)
  await run('each', '--out', file, 'find lagged', ...urls, 'http://localhost:1/none')
  assert.ok(existsSync(`${file}.unfinished`), 'a page failed: the run is not finished')
  const retried = await run('each', '--out', file, 'find lagged', ...urls, 'http://localhost:1/none')
  assert.match(retried.out, /^each: 3 pages, 1 failed, 2 kept from the file, saved /)
  assert.match(retried.out, /the same command run again fetches only the failed/)
  const other = await run('each', '--out', file, 'find lagged', urls[0])
  assert.match(other.out, /^each: 1 pages, 0 failed, saved /)
  assert.deepEqual(readOf(file), [urls[0]])
  assert.ok(!existsSync(`${file}.unfinished`))
})

test('each --from carries on too: the addresses are those of the records, in the same order', async () => {
  const file = join(home, 'each-from.out')
  const list = ref((await run('tab', `${base}/things-gone`)).out, /list of 3/)
  const first = await run('each', 'find Weight', '--from', list, '--out', file)
  assert.match(first.out, /^each: 3 pages, 1 failed, saved /)
  const second = await run('each', 'find Weight', '--from', ref((await run('tab', `${base}/things-gone`)).out, /list of 3/), '--out', file)
  assert.match(second.out, /^each: 3 pages, 1 failed, 2 kept from the file, saved /)
  assert.match(readFileSync(file, 'utf8'), /thing\/1[\s\S]*Weight 1 kg[\s\S]*thing\/2[\s\S]*Weight 2 kg[\s\S]*localhost:1\/none  error/)
})

test('an answer repeats the tab line only when the page or the tab changed since the last answer', async () => {
  const opened = (await run('tab', `${base}/counter`)).out
  assert.match(opened, /^tab \d+ +\S+\/counter +"/)
  const again = (await run('read')).out
  assert.match(again, /^tab \d+\n/)
  const clicked = (await run('click', 'Add')).out
  assert.match(clicked, /^tab \d+  — \d+ lines? gone/)
  const other = (await run('tab', `${base}/page/alpha`)).out
  assert.match(other, /^tab \d+ +\S+\/page\/alpha/)
  assert.match((await run('use', opened.match(/^tab (\d+)/)![1])).out, /^tab \d+ +\S+\/counter/)
})

test('viewport sets the tab size, mobile emulates a phone, reset restores, and it survives navigation', async () => {
  let r = await openRead(`${base}/vp`)
  assert.match(r.out, /wide layout/)
  assert.match(r.out, /inner 1280x900 touch false/)
  r = await run('viewport', '800x600')
  assert.match(r.out, /viewport 800x600/)
  r = await run('read')
  assert.match(r.out, /narrow layout/)
  assert.match(r.out, /inner 800x600 touch false/)
  r = await run('reload')
  assert.match(r.out, /viewport 800x600/)
  r = await run('read')
  assert.match(r.out, /inner 800x600/)
  r = await run('viewport', 'mobile')
  assert.match(r.out, /viewport mobile 390x664/)
  // A page decides on touch when its document is created, so a page already open is reloaded.
  await run('reload')
  r = await run('read')
  assert.match(r.out, /inner 390x664 touch true/)
  r = await run('viewport', 'reset')
  assert.match(r.out, /viewport 1280x900/)
  await run('reload')
  r = await run('read')
  assert.match(r.out, /inner 1280x900 touch false/)
  assert.doesNotMatch((await run('reload')).out, /viewport/)
  r = await run('viewport', 'big')
  assert.notEqual(r.code, 0)
  assert.match(r.out, /usage: browser-layer viewport/)
})
