'use strict'
initChrome({ title: 'Sign On', maximize: false })

const nickInput = $('#nick')
let state

async function init () {
  state = await pc.call('state')
  $('#myid').textContent = state.id
  $('#ver').textContent = 'Version ' + state.version
  $('#sounds').checked = state.sounds
  nickInput.value = state.profile.desiredNick || ''
  for (const n of state.knownNicks) $('#known').append(el('option', { value: n }))
  nickInput.focus()
  nickInput.select()
}

$('#sounds').addEventListener('change', e => pc.call('setSounds', e.target.checked))
$('#copyId').addEventListener('click', () => { pc.call('copy', state.id); alertBox('Your unique ID was copied to the clipboard. Send it to friends so they can add you to their Buddy List.', 'My ID') })
$('#whatNick').addEventListener('click', () => alertBox(
  'Your screen name is the nickname other people see in chat rooms and on their Buddy Lists.\n\n' +
  'Behind the scenes everyone also has a permanent unique ID (shown below the screen name box), so two people can never be confused.\n\n' +
  'If somebody already uses the screen name you pick, a number is added to make yours unique, for example "Sam" becomes "Sam1".',
  "What's a screen name?"))
$('#help').addEventListener('click', () => alertBox(
  'PeerChat is a peer-to-peer chat program: messages travel directly between the computers of the people chatting. There is no company server in the middle.\n\n' +
  '1. Pick a screen name and click Sign On.\n' +
  '2. Click "Chat" on your Buddy List to visit one of the chat rooms.\n' +
  '3. Every room has sub rooms for deeper conversations.\n' +
  '4. Create your own rooms and share the .pchat room file with friends.\n' +
  '5. Add buddies using their unique ID to see when they are online and send Instant Messages.',
  'PeerChat Help'))

nickInput.addEventListener('keydown', e => { if (e.key === 'Enter') signOn() })
$('#go').addEventListener('click', signOn)

let animTimer = null
function startProgress () {
  document.body.classList.add('busy')
  const steps = ['s1', 's2', 's3']
  const msgs = ['Connecting to the PeerChat network…', 'Finding other PeerChat users…', 'Making sure your screen name is unique…']
  let i = 0
  let blocks = 0
  const bar = $('#bar')
  bar.innerHTML = ''
  const tick = () => {
    blocks++
    if (bar.children.length < Math.floor((bar.clientWidth - 4) / 11)) bar.append(el('i'))
    const step = Math.min(2, Math.floor(blocks / 7))
    if (step !== i || blocks === 1) {
      i = step
      steps.forEach((s, k) => $('#' + s).classList.toggle('on', k <= i))
      $('#stage').textContent = msgs[i]
    }
  }
  tick()
  animTimer = setInterval(tick, 260)
}

async function signOn () {
  const v = nickInput.value.trim()
  if (!v) { await alertBox('Please enter a screen name.', 'Sign On', '⚠️'); nickInput.focus(); return }
  startProgress()
  try {
    await pc.call('signOn', v)
    // the main process opens the Buddy List and closes this window
  } catch (err) {
    clearInterval(animTimer)
    document.body.classList.remove('busy')
    await errorBox(err, 'Sign On')
    nickInput.focus()
  }
}

init()
