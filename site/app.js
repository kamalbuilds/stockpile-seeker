import { inCents, split } from './basket.js'

const spend = [
  { id: 'amazon', name: 'Amazon', cents: 2300 },
  { id: 'mcdonalds', name: "McDonald's", cents: 1200 },
  { id: 'coca-cola', name: 'Coca-Cola', cents: 600 },
  { id: 'netflix', name: 'Netflix', cents: 400 },
  { id: null, name: 'Corner shop', cents: 3000 },
]
let budget = 10
const $ = (s) => document.querySelector(s)
const money = (n) => '$' + n.toFixed(2)
const el = (tag, text) => Object.assign(document.createElement(tag), { textContent: text })

function step(label, sign, onClick) {
  const b = el('button', sign)
  b.type = 'button'
  b.setAttribute('aria-label', label)
  b.onclick = onClick
  return b
}

const rows = spend.map((s) => {
  const row = el('div', '')
  row.className = 'row'
  const value = el('b', '')
  const change = (by) => () => {
    s.cents = Math.min(20000, Math.max(0, s.cents + by))
    draw()
  }
  row.append(el('span', s.name), step(`Spend less at ${s.name}`, '−', change(-200)), value, step(`Spend more at ${s.name}`, '+', change(200)))
  $('#spend').append(row)
  return () => (value.textContent = money(s.cents / 100))
})

function draw() {
  rows.forEach((r) => r())
  $('#budget').textContent = '$' + budget
  const { legs, index } = split(spend, budget * 1e6)
  const shown = inCents([...legs.map((l) => l.micros), index].filter(Boolean))
  const line = (name, note, cents) => {
    const li = el('li', '')
    const left = el('span', name)
    left.append(el('small', note))
    li.append(left, el('b', money(cents / 100)))
    return li
  }
  const items = legs.map((l, i) => {
    const s = spend.find((x) => x.id === l.id)
    return line(s.name, `you spent ${money(s.cents / 100)}`, shown[i])
  })
  if (index) items.push(line('S&P 500 index', 'for spending with no listed company', shown.at(-1)))
  $('#basket').replaceChildren(...items)
  const total = legs.reduce((a, l) => a + l.micros, index)
  $('#total').textContent = money(total / 1e6)
  const out = spend.filter((s) => s.id && s.cents > 0 && !legs.some((l) => l.id === s.id)).map((s) => s.name)
  $('#leftover').textContent = out.length ? `${out.join(', ')} would get under $1, so that money went to the others.` : ''
}

$('#less').onclick = () => { budget = Math.max(1, budget - 1); draw() }
$('#more').onclick = () => { budget = Math.min(100, budget + 1); draw() }
draw()
$('.till').hidden = false
