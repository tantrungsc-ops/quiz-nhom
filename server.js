const express = require('express'), http = require('http'), { Server } = require('socket.io');
const QRCode = require('qrcode'), fs = require('fs'), path = require('path'), os = require('os');

const app = express(), server = http.createServer(app), io = new Server(server);
const questions = JSON.parse(fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8'));
const NUM_GROUPS = 6, MAX_POINTS = 1000, GRACE_MS = 300;

const groups = Array.from({ length: NUM_GROUPS }, (_, i) => ({ id: i + 1, name: null, token: null, score: 0, socketId: null }));
let phase = 'lobby', qIndex = -1, startedAt = 0, endsAt = 0, timer = null, answers = {}, results = [];

app.use(express.static(path.join(__dirname, 'public')));
app.get('/qr.png', async (req, res) => {
  res.type('png').send(await QRCode.toBuffer(String(req.query.text || ''), { margin: 1, width: 320 }));
});

const limitMs = () => (questions[qIndex].time || 20) * 1000;

function publicState() {
  const q = questions[qIndex], inQ = phase === 'question' || phase === 'reveal';
  return {
    phase, qIndex, total: questions.length, endsAt, now: Date.now(),
    question: inQ ? { text: q.text, options: q.options, limit: limitMs() / 1000 } : null,
    groups: groups.map(g => ({ id: g.id, name: g.name, score: g.score, online: !!g.socketId, answered: !!answers[g.id] })),
    reveal: phase === 'reveal' ? { correct: q.correct, results } : null,
  };
}
const broadcast = () => io.emit('state', publicState());

function startQuestion() {
  clearTimeout(timer);
  qIndex++;
  if (qIndex >= questions.length) { phase = 'final'; return; }
  phase = 'question'; answers = {}; results = [];
  startedAt = Date.now(); endsAt = startedAt + limitMs();
  timer = setTimeout(reveal, limitMs() + GRACE_MS);
}

function reveal() {
  if (phase !== 'question') return;
  clearTimeout(timer);
  const q = questions[qIndex];
  results = groups.filter(g => g.name).map(g => {
    const a = answers[g.id], correct = !!a && a.choice === q.correct;
    const points = correct ? Math.round(MAX_POINTS * (1 - a.ms / limitMs() / 2)) : 0;
    g.score += points;
    return { id: g.id, choice: a ? a.choice : null, ms: a ? a.ms : null, correct, points };
  });
  phase = 'reveal';
}

function resetGame() {
  clearTimeout(timer);
  groups.forEach(g => (g.score = 0));
  phase = 'lobby'; qIndex = -1; answers = {}; results = [];
}

io.on('connection', socket => {
  socket.on('host:join', () => socket.emit('state', publicState()));

  socket.on('host:next', () => {
    if (phase === 'lobby' || phase === 'reveal') startQuestion();
    else if (phase === 'question') reveal();
    else if (phase === 'final') resetGame();
    broadcast();
  });

  socket.on('player:join', ({ id, name, token }, ack) => {
    const g = groups[id - 1];
    if (!g) return ack && ack({ ok: false, error: 'Nhóm không hợp lệ' });
    if (g.socketId && g.token !== token) return ack && ack({ ok: false, error: 'Nhóm này đã có người vào' });
    g.name = String(name || `Nhóm ${id}`).slice(0, 20);
    g.token = token; g.socketId = socket.id; socket.data.gid = id;
    ack && ack({ ok: true, id });
    broadcast();
  });

  socket.on('player:answer', ({ choice }) => {
    const gid = socket.data.gid;
    if (!gid || phase !== 'question' || answers[gid] || ![0, 1, 2, 3].includes(choice)) return;
    const now = Date.now();
    if (now > endsAt + GRACE_MS) return;
    answers[gid] = { choice, ms: Math.min(now - startedAt, limitMs()) };
    const joined = groups.filter(g => g.name && g.socketId);
    if (joined.every(g => answers[g.id])) reveal();
    broadcast();
  });

  socket.on('disconnect', () => {
    const g = groups.find(x => x.socketId === socket.id);
    if (g) { g.socketId = null; broadcast(); }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  const ips = Object.values(os.networkInterfaces()).flat().filter(i => i.family === 'IPv4' && !i.internal).map(i => i.address);
  console.log(`Màn hình chiếu: http://${ips[0] || 'localhost'}:${PORT}/host.html`);
});
