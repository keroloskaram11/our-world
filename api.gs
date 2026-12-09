// OUR WORLD server API (Google Apps Script Web App).
// Accounts, chat and games live here; the browser never talks to the database
// directly and every move is validated on this side.
var PROJ = 'our-world-517215';
var BASE = 'https://firestore.googleapis.com/v1/projects/' + PROJ + '/databases/(default)/documents';
var SPACE = 'main';

function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function handle(e) {
  try { return out(route(JSON.parse((e && e.postData && e.postData.contents) || '{}'))); }
  catch (err) { return out({ error: String((err && err.message) || err) }); }
}

function route(r) {
  var a = r.action;
  if (a === 'signup') return signup(r);
  if (a === 'login') return login(r);
  if (a === 'me') return me(r);
  if (a === 'messages') return listMessages(r);
  if (a === 'send') return sendMessage(r);
  if (a === 'rooms') return listRooms(r);
  if (a === 'createRoom') return createRoom(r);
  if (a === 'joinRoom') return joinRoom(r);
  if (a === 'move') return move(r);
  return { error: 'unknown_action' };
}

/* ---------- accounts: two people, no public signup ---------- */
function sp() { return PropertiesService.getScriptProperties(); }
function users() { var raw = sp().getProperty('users'); return raw ? JSON.parse(raw) : {}; }
function saveUsers(u) { sp().setProperty('users', JSON.stringify(u)); }
function sha(s) {
  var d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s);
  return d.map(function (b) { return ((b & 0xff) + 0x100).toString(16).slice(1); }).join('');
}
function newId() { return Utilities.getUuid().replace(/-/g, '').slice(0, 12); }
function pub(u) { return { id: u.id, email: u.email, name: u.name, role: u.role || 'member', createdAt: u.createdAt }; }

function signup(r) {
  var email = String(r.email || '').trim().toLowerCase();
  var pass = String(r.password || '');
  var name = String(r.name || '').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { error: 'email_invalid' };
  if (pass.length < 8) return { error: 'password_short' };
  if (name.length < 1 || name.length > 40) return { error: 'name_invalid' };
  var u = users();
  if (Object.keys(u).length >= 2) return { error: 'space_full' };
  if (u[email]) return { error: 'email_taken' };
  var salt = newId();
  var id = newId();
  u[email] = { id: id, email: email, name: name, salt: salt, hash: sha(salt + ':' + pass), createdAt: Date.now(), role: Object.keys(u).length === 0 ? 'owner' : 'member' };
  saveUsers(u);
  return { token: issue(u[email].id), me: pub(u[email]) };
}

function login(r) {
  var email = String(r.email || '').trim().toLowerCase();
  var u = users()[email];
  if (!u || u.hash !== sha(u.salt + ':' + String(r.password || ''))) return { error: 'credentials' };
  return { token: issue(u.id), me: pub(u) };
}

function issue(id) {
  var t = newId() + newId();
  sp().setProperty('tok:' + t, id + '|' + (Date.now() + 1000 * 60 * 60 * 24 * 30));
  return t;
}

function auth(r) {
  var v = sp().getProperty('tok:' + String(r.token || ''));
  if (!v) throw new Error('unauthorized');
  var p = v.split('|');
  if (Number(p[1]) < Date.now()) throw new Error('token_expired');
  var u = users();
  for (var k in u) if (u[k].id === p[0]) return u[k];
  throw new Error('unauthorized');
}

function me(r) {
  var u = auth(r);
  var all = users();
  var members = Object.keys(all).map(function (k) { return pub(all[k]); });
  return { me: pub(u), members: members };
}

/* ---------- firestore over REST ---------- */
function fsFetch(path, opt) {
  var o = opt || {};
  o.headers = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() };
  o.muteHttpExceptions = true;
  var res = UrlFetchApp.fetch(BASE + path, o);
  var code = res.getResponseCode();
  var txt = res.getContentText();
  if (code === 404) return null;
  var d = txt ? JSON.parse(txt) : {};
  if (d.error) throw new Error(d.error.status + ':' + (d.error.message || ''));
  return d;
}
function toFs(o) {
  var f = {};
  for (var k in o) {
    var v = o[k];
    if (v === null || v === undefined) continue;
    if (typeof v === 'number') f[k] = { integerValue: String(Math.round(v)) };
    else if (typeof v === 'boolean') f[k] = { booleanValue: v };
    else if (Array.isArray(v)) f[k] = { arrayValue: { values: v.map(function (x) { return { stringValue: String(x) }; }) } };
    else f[k] = { stringValue: String(v) };
  }
  return f;
}
function fromFs(d) {
  var o = {};
  var f = (d && d.fields) || {};
  for (var k in f) {
    var v = f[k];
    if (v.stringValue !== undefined) o[k] = v.stringValue;
    else if (v.integerValue !== undefined) o[k] = Number(v.integerValue);
    else if (v.booleanValue !== undefined) o[k] = v.booleanValue;
    else if (v.arrayValue !== undefined) o[k] = (v.arrayValue.values || []).map(function (x) { return x.stringValue; });
  }
  return o;
}
function fsSet(path, o) {
  return fsFetch(path, { method: 'patch', contentType: 'application/json', payload: JSON.stringify({ fields: toFs(o) }) });
}

/* ---------- chat ---------- */
function listMessages(r) {
  auth(r);
  var d = fsFetch('/spaces/' + SPACE + '/messages?pageSize=200');
  var rows = ((d && d.documents) || []).map(function (x) { return fromFs(x); });
  rows.sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); });
  return { rows: rows };
}

function sendMessage(r) {
  var u = auth(r);
  var text = String(r.text || '').slice(0, 2000);
  if (!text.trim()) return { error: 'empty' };
  var id = newId();
  fsSet('/spaces/' + SPACE + '/messages/' + id, { id: id, authorId: u.id, authorName: u.name, text: text, createdAt: Date.now() });
  return { ok: true, id: id };
}

/* ---------- games: one room model, moves validated here ---------- */
function listRooms(r) {
  auth(r);
  var d = fsFetch('/spaces/' + SPACE + '/rooms?pageSize=100');
  var rows = ((d && d.documents) || []).map(function (x) { return fromFs(x); });
  return { rows: rows };
}

function getRoomObj(id) {
  var d = fsFetch('/spaces/' + SPACE + '/rooms/' + id);
  return d ? fromFs(d) : null;
}

function createRoom(r) {
  var u = auth(r);
  if (r.game !== 'xo') return { error: 'unknown_game' };
  var id = newId().slice(0, 6).toUpperCase();
  var room = {
    id: id, game: 'xo', mode: 'versus', status: 'open', hostId: u.id,
    p1: u.id, p1name: u.name, p2: '', p2name: '',
    board: '.........', turn: u.id, marks: u.id + ':X', winner: '', version: 1, createdAt: Date.now(), updatedAt: Date.now(),
  };
  fsSet('/spaces/' + SPACE + '/rooms/' + id, room);
  return { room: room };
}

function joinRoom(r) {
  var u = auth(r);
  var room = getRoomObj(String(r.id || '').toUpperCase());
  if (!room) return { error: 'room_not_found' };
  if (room.p2 && room.p2 !== u.id) return { error: 'room_full' };
  if (room.p1 === u.id) return { room: room };
  room.p2 = u.id;
  room.p2name = u.name;
  room.status = 'playing';
  room.marks = room.marks + ',' + u.id + ':O';
  room.version = Number(room.version) + 1;
  room.updatedAt = Date.now();
  fsSet('/spaces/' + SPACE + '/rooms/' + room.id, room);
  return { room: room };
}

function markOf(room, id) {
  var parts = String(room.marks || '').split(',');
  for (var i = 0; i < parts.length; i++) {
    var kv = parts[i].split(':');
    if (kv[0] === id) return kv[1];
  }
  return '';
}

function winnerOf(b) {
  var L = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
  for (var i = 0; i < L.length; i++) {
    var a = L[i][0], c = L[i][1], d = L[i][2];
    if (b[a] !== '.' && b[a] === b[c] && b[a] === b[d]) return b[a];
  }
  return '';
}

function move(r) {
  var u = auth(r);
  var room = getRoomObj(String(r.id || '').toUpperCase());
  if (!room) return { error: 'room_not_found' };
  if (room.status !== 'playing') return { error: 'not_playing' };
  if (room.turn !== u.id) return { error: 'not_your_turn' };
  var cell = Number(r.cell);
  if (!(cell >= 0 && cell <= 8)) return { error: 'bad_cell' };
  var b = String(room.board).split('');
  if (b[cell] !== '.') return { error: 'cell_taken' };
  b[cell] = markOf(room, u.id);
  var board = b.join('');
  var w = winnerOf(b);
  var full = board.indexOf('.') === -1;
  var other = room.p1 === u.id ? room.p2 : room.p1;
  room.board = board;
  room.winner = w ? u.id : '';
  room.status = w || full ? 'done' : 'playing';
  room.turn = w || full ? '' : other;
  room.version = Number(room.version) + 1;
  room.updatedAt = Date.now();
  fsSet('/spaces/' + SPACE + '/rooms/' + room.id, room);
  return { room: room };
}
