'use strict'
initChrome({ title: 'Sign On', maximize: false })

const nickInput = $('#nick')
const answerInput = $('#answer')
let state
let skipHuman = false // only true in automated tests of the development build

async function newPicture () {
  try {
    const ch = await pc.call('humanChallenge')
    $('#captcha').src = ch.image
    skipHuman = !!ch.skip
  } catch (err) { errorBox(err) }
  answerInput.value = ''
}

async function init () {
  state = await pc.call('state')
  $('#myid').textContent = state.id
  $('#myid').title = state.id
  $('#ver').textContent = 'Version ' + state.version
  $('#sounds').checked = state.sounds
  $('#autoRoom').checked = state.autoJoinRoom
  nickInput.value = state.profile.desiredNick || ''
  for (const n of state.knownNicks) $('#known').append(el('option', { value: n }))
  await newPicture()
  if (nickInput.value) answerInput.focus(); else nickInput.focus()
}

$('#newPic').addEventListener('click', () => { newPicture(); answerInput.focus() })
$('#sounds').addEventListener('change', e => pc.call('setSounds', e.target.checked))
$('#copyId').addEventListener('click', () => { pc.call('copy', state.id); alertBox('Your unique ID was copied to the clipboard. Send it to friends so they can add you to their Buddy List.', 'My ID') })
$('#whatNick').addEventListener('click', () => alertBox(
  'Your screen name is the nickname other people see in chat rooms and on their Buddy Lists.\n\n' +
  'Behind the scenes everyone also has a permanent unique ID, so two people can never be confused.\n\n' +
  'If somebody already uses the screen name you pick, a number is added to make yours unique, for example "Sam" becomes "Sam1".',
  "What's a screen name?"))
$('#help').addEventListener('click', () => alertBox(
  'PeerChat is a peer-to-peer chat program: messages travel directly between the computers of the people chatting. There is no company server in the middle.\n\n' +
  '1. Pick a screen name, type the characters from the picture and click Sign On.\n' +
  '2. You land in Town Square, the main chat room. Just say hi!\n' +
  '3. Click "Chat Rooms" on your Buddy List to visit the other rooms and their sub rooms.\n' +
  '4. Right-click anyone in a room to send them an Instant Message or add them as a buddy.\n' +
  '5. Create your own rooms and share the .pchat room file with friends.',
  'PeerChat Help'))

nickInput.addEventListener('keydown', e => { if (e.key === 'Enter') { if (answerInput.value.trim()) signOn(); else answerInput.focus() } })
answerInput.addEventListener('keydown', e => { if (e.key === 'Enter') signOn() })
$('#go').addEventListener('click', signOn)

const STAGES = {
  stamp: ['Securing your new ID…', 'One time only: your computer is creating a proof-of-work stamp for your ID. This takes a few seconds and makes it expensive for robots to flood PeerChat with fake users.'],
  connect: ['Connecting to the PeerChat network…', "No servers involved: you are joining a network of other PeerChat users' computers."],
  peers: ['Finding other PeerChat users…', 'Looking for people online right now.'],
  name: ['Making sure your screen name is unique…', 'If someone already has your screen name, a number is added to yours.']
}
const ORDER = ['stamp', 'connect', 'peers', 'name']
let animTimer = null

function setStage (stage) {
  if (stage === 'stamp') $('#s-stamp').classList.remove('hidden')
  const idx = ORDER.indexOf(stage)
  ORDER.forEach((s, k) => $('#s-' + s).classList.toggle('on', k <= idx))
  $('#stage').textContent = STAGES[stage][0]
  $('#stageHint').textContent = STAGES[stage][1]
}

function startProgress () {
  document.body.classList.add('busy')
  $('#s-stamp').classList.add('hidden')
  const bar = $('#bar')
  bar.innerHTML = ''
  setStage('connect')
  animTimer = setInterval(() => {
    if (bar.children.length >= Math.floor((bar.clientWidth - 4) / 11)) bar.innerHTML = ''
    bar.append(el('i'))
  }, 220)
}

async function signOn () {
  const nick = nickInput.value.trim()
  if (!nick) { await alertBox('Please enter a screen name.', 'Sign On', '⚠️'); nickInput.focus(); return }
  const answer = answerInput.value.trim()
  if (!answer && !skipHuman) { await alertBox('Please type the characters you see in the picture.', 'Sign On', '⚠️'); answerInput.focus(); return }
  startProgress()
  try {
    await pc.call('signOn', nick, answer, { autoJoinRoom: $('#autoRoom').checked })
    // the main process opens the Buddy List (and Town Square) and closes this window
  } catch (err) {
    clearInterval(animTimer)
    document.body.classList.remove('busy')
    await errorBox(err, 'Sign On')
    await newPicture()
    if (/screen name/i.test(cleanErr(err))) nickInput.focus(); else answerInput.focus()
  }
}

pc.on(ev => { if (ev.type === 'signon-stage' && STAGES[ev.stage]) setStage(ev.stage) })

init()
