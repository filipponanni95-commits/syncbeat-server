require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { AccessToken } = require('livekit-server-sdk');

const app = express();
app.use(cors());
app.use(express.json());

// Cartella temporanea per i brani caricati
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir);
app.use('/uploads', express.static(uploadDir));

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || '.mp3';
    cb(null, `track-${Date.now()}${ext}`);
  }
});
const upload = multer({ storage, limits: { fileSize: 25 * 1024 * 1024 } });

app.get('/', (req, res) => {
  res.send('SyncBeat Server attivo!');
});

// Upload brani dal telefono
app.post('/upload-track', upload.single('audio'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Nessun file caricato' });
  const protocol = req.headers['x-forwarded-proto'] || req.protocol;
  const host = req.get('host');
  res.json({
    trackUrl: `${protocol}://${host}/uploads/${req.file.filename}`,
    title: req.file.originalname.replace(/\.[^/.]+$/, '')
  });
});

// Generazione token vocale LiveKit
app.post('/get-livekit-token', async (req, res) => {
  const { roomId, username } = req.body;
  if (!roomId || !username) {
    return res.status(400).json({ error: 'roomId e username obbligatori' });
  }
  try {
    const at = new AccessToken(
      process.env.LIVEKIT_API_KEY,
      process.env.LIVEKIT_API_SECRET,
      {
        identity: `${username}-${Math.floor(Math.random() * 10000)}`,
        name: username,
      }
    );
    at.addGrant({
      roomJoin: true,
      room: roomId,
      canPublish: true,
      canSubscribe: true,
    });
    const token = await at.toJwt();
    res.json({ token, serverUrl: process.env.LIVEKIT_URL });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Errore token LiveKit' });
  }
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] }
});

const rooms = {};

io.on('connection', (socket) => {
  socket.on('sync_time', (clientSentTime, callback) => {
    callback({ clientSentTime, serverTime: Date.now() });
  });

  socket.on('join_room', ({ roomId, username }) => {
    socket.join(roomId);
    socket.data.roomId = roomId;
    socket.data.username = username;

    if (!rooms[roomId]) {
      rooms[roomId] = {
        trackUrl: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3',
        isPlaying: false,
        trackPosition: 0,
        startedAtServerTime: null,
        users: {}
      };
    }
    rooms[roomId].users[socket.id] = { id: socket.id, username };
    socket.emit('room_state', rooms[roomId]);
    io.to(roomId).emit('users_update', Object.values(rooms[roomId].users));
  });

  socket.on('playback_command', ({ roomId, action, trackPosition, trackUrl }) => {
    const room = rooms[roomId];
    if (!room) return;
    const executeAt = Date.now() + 300;
    if (trackUrl) room.trackUrl = trackUrl;

    if (action === 'PLAY') {
      room.isPlaying = true;
      room.trackPosition = trackPosition ?? room.trackPosition;
      room.startedAtServerTime = executeAt;
    } else if (action === 'PAUSE') {
      room.isPlaying = false;
      room.trackPosition = trackPosition ?? 0;
      room.startedAtServerTime = null;
    }

    io.to(roomId).emit('sync_playback', {
      action,
      trackUrl: room.trackUrl,
      trackPosition: room.trackPosition,
      executeAtServerTime: executeAt
    });
  });

  socket.on('disconnect', () => {
    const { roomId } = socket.data;
    if (roomId && rooms[roomId]) {
      delete rooms[roomId].users[socket.id];
      io.to(roomId).emit('users_update', Object.values(rooms[roomId].users));
      if (Object.keys(rooms[roomId].users).length === 0) delete rooms[roomId];
    }
  });
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => console.log(`SyncBeat Server attivo sulla porta ${PORT}`));
