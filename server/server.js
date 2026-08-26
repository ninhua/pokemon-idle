// ============================================================
// 口袋挂机 联机服务器
// ============================================================
const { WebSocketServer } = require('ws');
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = 8081;
const HEARTBEAT_INTERVAL = 30000; // 复用 8081 端口，无需额外端口映射

// 在线玩家
const players = new Map();
const playerNames = new Map(); // playerId -> name (persistent across reconnects)

// ============ 组队系统 ============
const teams = new Map(); // teamId -> { id, name, leaderId, members: [playerId], createdAt }
let teamIdCounter = 0;

// ============ 好友系统 ============
const friendRequests = []; // { fromName, toName, status: 'pending'|'accepted'|'rejected', time }
const friendships = new Map(); // playerName -> Set of friendNames
const FRIENDS_FILE = path.join(__dirname, 'data/friendships.json');

// 持久化好友关系
function loadFriendships() {
  try {
    if (fs.existsSync(FRIENDS_FILE)) {
      const data = JSON.parse(fs.readFileSync(FRIENDS_FILE, 'utf-8'));
      for (const [name, friends] of Object.entries(data)) {
        friendships.set(name, new Set(friends));
      }
      console.log(`[好友] 已加载 ${friendships.size} 个玩家的好友关系`);
    }
  } catch (e) { console.error('[好友] 加载失败:', e.message); }
}
function saveFriendships() {
  try {
    const dir = path.dirname(FRIENDS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const obj = {};
    friendships.forEach((friends, name) => { obj[name] = [...friends]; });
    fs.writeFileSync(FRIENDS_FILE, JSON.stringify(obj), 'utf-8');
  } catch (e) { console.error('[好友] 保存失败:', e.message); }
}

// ============ 组队持久化 ============
const TEAMS_FILE = path.join(__dirname, 'data/teams.json');
function loadTeams() {
  try {
    if (fs.existsSync(TEAMS_FILE)) {
      const data = JSON.parse(fs.readFileSync(TEAMS_FILE, 'utf-8'));
      for (const [id, team] of Object.entries(data)) {
        teams.set(id, team);
        const numId = parseInt(id.replace('team', ''));
        if (numId > teamIdCounter) teamIdCounter = numId;
      }
      console.log(`[组队] 已加载 ${teams.size} 个队伍`);
    }
  } catch (e) { console.error('[组队] 加载失败:', e.message); }
}
function saveTeams() {
  try {
    const dir = path.dirname(TEAMS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const obj = {};
    teams.forEach((team, id) => { obj[id] = { ...team, members: [...team.members] }; });
    fs.writeFileSync(TEAMS_FILE, JSON.stringify(obj), 'utf-8');
  } catch (e) { console.error('[组队] 保存失败:', e.message); }
}

// ============ 好友请求持久化 ============
const FRIEND_REQUESTS_FILE = path.join(__dirname, 'data/friend_requests.json');
function loadFriendRequests() {
  try {
    if (fs.existsSync(FRIEND_REQUESTS_FILE)) {
      const data = JSON.parse(fs.readFileSync(FRIEND_REQUESTS_FILE, 'utf-8'));
      friendRequests.push(...data);
      console.log(`[好友请求] 已加载 ${data.length} 条`);
    }
  } catch (e) { console.error('[好友请求] 加载失败:', e.message); }
}
function saveFriendRequests() {
  try {
    const dir = path.dirname(FRIEND_REQUESTS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(FRIEND_REQUESTS_FILE, JSON.stringify(friendRequests), 'utf-8');
  } catch (e) { console.error('[好友请求] 保存失败:', e.message); }
}

// 聊天历史
const chatHistory = [];
const MAX_CHAT = 100;
const CHAT_FILE = path.join(__dirname, 'data/chat_history.json');

function loadChatHistory() {
  try {
    if (fs.existsSync(CHAT_FILE)) {
      const data = JSON.parse(fs.readFileSync(CHAT_FILE, 'utf-8'));
      chatHistory.push(...data);
      console.log(`[聊天] 已加载 ${data.length} 条历史消息`);
    }
  } catch (e) { console.error('[聊天] 加载失败:', e.message); }
}

function saveChatHistory() {
  try {
    const dir = path.dirname(CHAT_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(CHAT_FILE, JSON.stringify(chatHistory), 'utf-8');
  } catch (e) { console.error('[聊天] 保存失败:', e.message); }
}

// ============ 合作 Boss 系统 ============
const BOSS_TYPES = [
  { name: '超梦', hp: 500000, atk: 30, spriteId: 150, reward: 250000 },
  { name: '烈空坐', hp: 800000, atk: 40, spriteId: 384, reward: 400000 },
  { name: '固拉多', hp: 1000000, atk: 50, spriteId: 383, reward: 500000 },
  { name: '盖欧卡', hp: 1000000, atk: 50, spriteId: 382, reward: 500000 },
  { name: '骑拉帝纳', hp: 1500000, atk: 60, spriteId: 487, reward: 800000 },
  { name: '阿尔宙斯', hp: 3000000, atk: 80, spriteId: 493, reward: 1500000 },
];

let currentBoss = null;
let bossLevel = 0;
const bossJoined = new Set(); // playerName -> 已明确加入当前 Boss
const BOSS_JOINED_FILE = path.join(__dirname, 'data/boss_joined.json');

function loadBossJoined() {
  try {
    if (fs.existsSync(BOSS_JOINED_FILE)) {
      const data = JSON.parse(fs.readFileSync(BOSS_JOINED_FILE, 'utf-8'));
      data.forEach(id => bossJoined.add(id));
      console.log(`[BOSS] 已加载 ${bossJoined.size} 个参战玩家`);
    }
  } catch (e) { console.error('[BOSS] 加载失败:', e.message); }
}

function saveBossJoined() {
  try {
    const dir = path.dirname(BOSS_JOINED_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(BOSS_JOINED_FILE, JSON.stringify([...bossJoined]), 'utf-8');
  } catch (e) { console.error('[BOSS] 保存失败:', e.message); }
}
const offlineAttackers = new Map(); // playerName -> { playerId, lastDamage, timer, disconnectTime }
const offlineRewards = new Map(); // playerName -> [{ reward, bossName, time }]
const playerLastAttackDmg = new Map(); // playerName -> last per-attack damage

function spawnBoss() {
  if (bossLevel >= BOSS_TYPES.length) bossLevel = 0;
  const template = BOSS_TYPES[bossLevel];
  const hpMultiplier = 1 + bossLevel * 0.5;
  currentBoss = {
    name: template.name,
    maxHp: Math.floor(template.hp * hpMultiplier),
    hp: Math.floor(template.hp * hpMultiplier),
    atk: template.atk,
    sprite: `sprites/pokemon/${template.spriteId}.png`,
    spriteId: template.spriteId,
    reward: template.reward,
    level: bossLevel + 1,
    attackers: {}, // playerId -> totalDamage
  };
  bossLevel++;
  console.log(`🐉 Boss 出现: ${currentBoss.name} Lv.${currentBoss.level} HP:${currentBoss.hp}`);
  broadcastAll('boss_spawn', {
    name: currentBoss.name,
    hp: currentBoss.hp,
    maxHp: currentBoss.maxHp,
    atk: currentBoss.atk,
    sprite: currentBoss.sprite,
    level: currentBoss.level,
    reward: currentBoss.reward,
  });
}

function bossDefeated() {
  const name = currentBoss.name;
  const totalReward = currentBoss.reward;
  const attackers = currentBoss.attackers;
  
  // 按伤害排名
  const sorted = Object.entries(attackers).sort((a, b) => b[1] - a[1]);
  const totalDmg = sorted.reduce((s, [, d]) => s + d, 0);
  
  const top3 = sorted.slice(0, 3).map(([id, dmg]) => {
    let playerName = id;
    players.forEach((data, ws) => {
      if (data.id === id) playerName = data.name;
    });
    const share = Math.round(totalReward * dmg / totalDmg);
    return { name: playerName, damage: dmg, reward: share };
  });

  // 按伤害比例分配奖励给所有参与者
  const allRewards = sorted.map(([id, dmg]) => {
    let playerName = playerNames.get(id) || findPlayerById(id)?.name || '未知';
    const share = Math.round(totalReward * dmg / totalDmg);
    addChatMessage('💰', `${playerName} 获得 ${share.toLocaleString()} 金币 (${Math.round(dmg/totalDmg*100)}%)`, 'system');
    return { playerId: id, name: playerName, reward: share };
  });

  // 收集所有队伍成员，队伍额外奖励
  const teamRewards = [];
  const seenPlayers = new Set();
  for (const [, team] of teams) {
    const teamMembers = team.members.filter(mid => attackers[mid]);
    if (teamMembers.length >= 2) {
      for (const mid of teamMembers) {
        if (!seenPlayers.has(mid)) {
          seenPlayers.add(mid);
          const pname = playerNames.get(mid) || findPlayerById(mid)?.name || '未知';
          teamRewards.push({ playerId: mid, name: pname, teamName: team.name });
        }
      }
    }
  }

  broadcastAll('boss_defeated', { name, reward: totalReward, top3, teamRewards, allRewards });
  addChatMessage('🏆', `${name} 被击败! 总奖励 ${totalReward.toLocaleString()} 金币`, 'system');
  if (teamRewards.length > 0) {
    addChatMessage('👥', `组队加成：${teamRewards.map(t => t.name).join('、')} (队伍协作)`, 'system');
  }
  
  console.log(`🏆 Boss ${name} 被击败! 总奖励: ${totalReward}金币, 参与者: ${allRewards.length}人, 组队: ${teamRewards.length}人`);
  
  // 清理所有离线攻击者
  for (const [pname, data] of offlineAttackers) {
    clearInterval(data.timer);
    // 存储奖励给离线玩家
    const reward = allRewards.find(r => r.playerId === data.playerId);
    if (reward) {
      if (!offlineRewards.has(pname)) offlineRewards.set(pname, []);
      offlineRewards.get(pname).push({ reward: reward.reward, bossName: name, time: Date.now() });
    }
  }
  offlineAttackers.clear();
  bossJoined.clear();
  saveBossJoined();
  
  currentBoss = null;
  // 30秒后刷新下一个 Boss
  setTimeout(() => {
    if (!currentBoss) spawnBoss();
  }, 30000);
}

function attackBoss(playerId, damage) {
  if (!currentBoss) return { error: '没有正在活动的 Boss' };
  if (currentBoss.hp <= 0) return { error: 'Boss 已被击败' };
  if (!bossJoined.has(playerId)) return { error: '请先点击挑战BOSS加入战斗' };
  
  // 组队加成：每多1个队友 +25% 伤害
  let teamBonus = 0;
  for (const [, team] of teams) {
    if (team.members.includes(playerId)) {
      teamBonus = (team.members.length - 1) * 0.25;
      break;
    }
  }
  const boostedDamage = Math.floor(damage * (1 + teamBonus));
  const actualDamage = Math.min(boostedDamage, currentBoss.hp);
  currentBoss.hp -= actualDamage;
  
  // 记录伤害
  if (!currentBoss.attackers[playerId]) {
    currentBoss.attackers[playerId] = 0;
  }
  currentBoss.attackers[playerId] += actualDamage;
  
  const result = {
    damage: actualDamage,
    baseDamage: damage,
    teamBonus: teamBonus > 0 ? Math.round(teamBonus * 100) : 0,
    bossHp: currentBoss.hp,
    bossMaxHp: currentBoss.maxHp,
    bossName: currentBoss.name,
    defeated: currentBoss.hp <= 0,
  };
  
  broadcastAll('boss_damage', {
    playerId,
    playerName: playerNames.get(playerId) || findPlayerById(playerId)?.name || '未知',
    damage: actualDamage,
    totalDamage: currentBoss.attackers[playerId],
    bossHp: currentBoss.hp,
    bossMaxHp: currentBoss.maxHp,
    bossName: currentBoss.name,
    attackers: Object.entries(currentBoss.attackers).map(([id, dmg]) => ({
      playerId: id,
      name: playerNames.get(id) || findPlayerById(id)?.name || '未知',
      damage: dmg
    })).sort((a, b) => b.damage - a.damage)
  });
  
  if (currentBoss.hp <= 0) {
    bossDefeated();
  }
  
  return result;
}

// 离线玩家直接攻击（不计算组队，但广播 HP 变化）
let lastOfflineBroadcast = 0;
function attackBossDirect(playerName, playerId, damage) {
  if (!currentBoss || currentBoss.hp <= 0) return;
  const actualDamage = Math.min(damage, currentBoss.hp);
  currentBoss.hp -= actualDamage;
  if (!currentBoss.attackers[playerId]) currentBoss.attackers[playerId] = 0;
  currentBoss.attackers[playerId] += actualDamage;
  // 节流广播（每 3 秒最多一次，避免多离线玩家同时广播）
  const now = Date.now();
  if (now - lastOfflineBroadcast >= 3000) {
    lastOfflineBroadcast = now;
    broadcastAll('boss_damage', {
      playerId,
      playerName: playerName,
      damage: actualDamage,
      totalDamage: currentBoss.attackers[playerId],
      bossHp: currentBoss.hp,
      bossMaxHp: currentBoss.maxHp,
      bossName: currentBoss.name,
      attackers: Object.entries(currentBoss.attackers).map(([id, dmg]) => ({
        playerId: id,
        name: playerNames.get(id) || findPlayerById(id)?.name || '未知',
        damage: dmg
      })).sort((a, b) => b.damage - a.damage)
    });
  }
  if (currentBoss.hp <= 0) bossDefeated();
}

// 启动时生成第一个 Boss
// spawnBoss() 在 wss 初始化后调用

// 静态文件服务
const GAME_DIR = path.join(__dirname, '..', 'pokeidle-deploy-old');
const MIME = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg', '.gif': 'image/gif', '.ico': 'image/x-icon',
};

// 创建 HTTP + WebSocket 服务器
const server = http.createServer((req, res) => {
  // 健康检查 / API
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', players: players.size }));
    return;
  }
  if (req.url === '/api/players') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    const list = [];
    players.forEach((data, ws) => { if (ws.readyState === 1) list.push(data); });
    res.end(JSON.stringify(list));
    return;
  }

  // 静态文件
  let filePath = decodeURIComponent(req.url.split('?')[0]);
  if (filePath === '/' || filePath === '') filePath = '/index.html';
  filePath = path.join(GAME_DIR, filePath);
  
  const ext = path.extname(filePath);
  const contentType = MIME[ext] || 'application/octet-stream';

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end('Not Found');
    } else {
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0',
      });
      res.end(data);
    }
  });
});

// WebSocket
const wss = new WebSocketServer({ server });

// playerIdCounter removed - using persistent UUIDs from client

function broadcast(type, data, excludeWs = null) {
  const msg = JSON.stringify({ type, data, time: Date.now() });
  wss.clients.forEach(client => {
    if (client !== excludeWs && client.readyState === 1) {
      client.send(msg);
    }
  });
}

function broadcastAll(type, data) {
  const msg = JSON.stringify({ type, data, time: Date.now() });
  wss.clients.forEach(client => {
    if (client.readyState === 1) {
      client.send(msg);
    }
  });
}

// ============ 玩家数据持久化 ============
const PLAYERS_DIR = path.join(__dirname, 'data/players');
if (!fs.existsSync(PLAYERS_DIR)) fs.mkdirSync(PLAYERS_DIR, { recursive: true });

function loadPlayerData(playerId) {
  try {
    const file = path.join(PLAYERS_DIR, `${playerId}.json`);
    if (fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf-8'));
    }
  } catch(e) { console.error('[玩家数据] 加载失败:', e.message); }
  return null;
}

function savePlayerData(playerId, data) {
  try {
    const file = path.join(PLAYERS_DIR, `${playerId}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...data, lastSaved: Date.now() }, null, 2), 'utf-8');
  } catch(e) { console.error('[玩家数据] 保存失败:', e.message); }
}

const pendingPlayers = new Map(); // ws -> { timer }

wss.on('connection', (ws) => {
  // 不立即分配 ID，等待客户端发送 reconnect 消息
  ws._pending = true;
  let playerData = null;

  // 10秒内未收到 reconnect 消息则断开
  const pendingTimer = setTimeout(() => {
    if (ws._pending) {
      console.log('[超时] 未收到 reconnect 消息，断开连接');
      ws.close(4001, 'timeout');
    }
  }, 10000);

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString());

      // 处理首条消息：必须是 reconnect 类型
      if (ws._pending) {
        ws._pending = false;
        clearTimeout(pendingTimer);

        // 使用客户端提供的持久化 ID，或生成新 UUID
        let playerId = (msg.data && msg.data.playerId) ? msg.data.playerId : null;
        // 验证 ID 合法性（防止路径遍历）
        if (!playerId || !/^[a-zA-Z0-9_-]+$/.test(playerId)) {
          const crypto = require('crypto');
          playerId = crypto.randomUUID();
        }

        // 加载服务器端玩家数据
        const savedData = loadPlayerData(playerId);
        const name = (msg.data && msg.data.name) || (savedData && savedData.name) || `训练师${playerId.substring(0, 6)}`;

        playerData = {
          id: playerId,
          name: name,
          pokemon: savedData?.pokemon ?? (msg.data?.pokemon ?? 0),
          level: savedData?.level ?? (msg.data?.level ?? 1),
          gold: savedData?.gold ?? (msg.data?.gold ?? 0),
          kills: savedData?.kills ?? (msg.data?.kills ?? 0),
          region: savedData?.region ?? (msg.data?.region ?? '丰缘'),
          online: true,
          joinedAt: Date.now(),
          gameData: savedData?.gameData ?? null,
        };

        players.set(ws, playerData);
        playerNames.set(playerId, playerData.name);

        // 清理旧连接（同名玩家）
        for (const [oldWs, oldData] of players) {
          if (oldData.id === playerId && oldWs !== ws) {
            if (oldWs.readyState === 1) oldWs.close(4001, 'replaced');
            players.delete(oldWs);
            break;
          }
        }

        console.log(`[+] ${playerData.name} 上线 ID:${playerId.substring(0,8)}... (${players.size} 人在线)`);

        // 发送欢迎信息
        const bossInfo = currentBoss ? {
          name: currentBoss.name, hp: currentBoss.hp, maxHp: currentBoss.maxHp,
          atk: currentBoss.atk, sprite: currentBoss.sprite, level: currentBoss.level, reward: currentBoss.reward,
        } : null;

        ws.send(JSON.stringify({
          type: 'welcome',
          data: { playerId, onlineCount: players.size, chatHistory: chatHistory.slice(-20),
            message: '欢迎来到口袋挂机联机大厅！', boss: bossInfo },
          time: Date.now()
        }));

        // 广播上线
        broadcastAll('player_online', playerData);
        broadcastAll('player_list', getPlayerList());
        addChatMessage('系统', `${playerData.name} 进入了游戏`, 'system');

        // 处理 reconnect 消息中的额外逻辑
        if (msg.type === 'reconnect') {
          handleReconnect(ws, msg, playerData);
        }
        return;
      }

      // 正常消息处理
      if (!playerData) return;
      console.log(`[MSG] ${playerData.name}: ${msg.type}`);
      handleMessage(ws, msg, playerData);
    } catch (e) {
      console.error('消息解析失败:', e);
    }
  });

  ws.on('close', () => {
    if (!playerData) return;

    // 保存玩家数据到服务器
    savePlayerData(playerData.id, {
      name: playerData.name,
      pokemon: playerData.pokemon,
      level: playerData.level,
      gold: playerData.gold,
      kills: playerData.kills,
      region: playerData.region,
      gameData: playerData.gameData,
    });

    console.log(`[-] ${playerData.name} 下线 (${players.size - 1} 人在线)`);

    // 如果明确加入了 Boss 战，启动离线自动攻击
    if (currentBoss && currentBoss.hp > 0 && bossJoined.has(playerData.id)) {
      const perAttack = playerLastAttackDmg.get(playerData.id) || 100;
      console.log(`[离线] ${playerData.name} 进入离线挂机，每击 ${perAttack} 伤害`);
      const timer = setInterval(() => {
        if (!currentBoss || currentBoss.hp <= 0) {
          clearInterval(timer);
          offlineAttackers.delete(playerData.id);
          return;
        }
        const dmg = Math.floor(perAttack * 0.8);
        if (dmg > 0) attackBossDirect(playerData.name, playerData.id, dmg);
      }, 3000);
      offlineAttackers.set(playerData.id, {
        playerId: playerData.id, lastDamage: perAttack, timer, disconnectTime: Date.now()
      });
    }

    players.delete(ws);
    addChatMessage('系统', `${playerData.name} 离开了游戏`, 'system');
    broadcastAll('player_offline', { id: playerData.id });
    broadcastAll('player_list', getPlayerList());
  });

  ws.on('error', (err) => {
    console.error('WebSocket error:', err.message);
  });
});

function handleReconnect(ws, msg, playerData) {
  // 重连：恢复队伍关系、离线攻击、Boss伤害等
  restoreTeamMembership(playerData.id, playerData.name);
  let myTeam = null;
  for (const [tid, t] of teams) {
    if (t.members.includes(playerData.id)) {
      myTeam = { id: t.id, name: t.name, leaderId: t.leaderId, members: t.members };
      break;
    }
  }
  // 停止离线自动攻击
  if (offlineAttackers.has(playerData.id)) {
    const od = offlineAttackers.get(playerData.id);
    clearInterval(od.timer);
    offlineAttackers.delete(playerData.id);
    console.log(`[离线] ${playerData.name} 重连，停止离线挂机`);
  }
  // 合并 Boss 伤害
  if (currentBoss && currentBoss.attackers) {
    const sameName = Object.entries(currentBoss.attackers)
      .filter(([id]) => playerNames.get(id) === playerData.name && id !== playerData.id);
    if (sameName.length > 0) {
      const total = sameName.reduce((s, [,d]) => s + d, 0);
      sameName.forEach(([id]) => delete currentBoss.attackers[id]);
      if (!currentBoss.attackers[playerData.id]) currentBoss.attackers[playerData.id] = 0;
      currentBoss.attackers[playerData.id] += total;
      console.log(`[合并] ${playerData.name} Boss伤害 ${total} 已合并`);
    }
  }
  if (msg.data && msg.data.level) {
    playerData.level = msg.data.level;
    playerData.pokemon = msg.data.pokemon || 0;
    playerData.gold = msg.data.gold || 0;
    playerData.kills = msg.data.kills || 0;
    playerData.region = msg.data.region || '丰缘';
  }
  broadcastAll('player_list', getPlayerList());
  // 发送离线奖励
  const pendingRewards = offlineRewards.get(playerData.id);
  if (pendingRewards && pendingRewards.length > 0) {
    const totalReward = pendingRewards.reduce((s, r) => s + r.reward, 0);
    ws.send(JSON.stringify({ type: 'offline_rewards', data: { rewards: pendingRewards, total: totalReward }, time: Date.now() }));
    offlineRewards.delete(playerData.id);
    console.log(`[离线] ${playerData.name} 获得离线奖励 ${totalReward.toLocaleString()} 金币`);
  }
  // 发送重连确认
  const friendList = getFriendList(playerData.id);
  ws.send(JSON.stringify({ type: 'reconnected', data: { playerId: playerData.id, name: playerData.name, friends: friendList, team: myTeam, bossJoined: bossJoined.has(playerData.id) }, time: Date.now() }));
}

function handleMessage(ws, msg, playerData) {
  if (!playerData) return;

  switch (msg.type) {
    case 'reconnect':
      handleReconnect(ws, msg, playerData);
      break;

    case 'state_update':
      // 更新玩家状态
      Object.assign(playerData, msg.data);
      playerData.online = true;
      // 每60秒存一次盘（节流，避免频繁写入）
      const now = Date.now();
      if (!playerData._lastSave || now - playerData._lastSave > 60000) {
        playerData._lastSave = now;
        savePlayerData(playerData.id, {
          name: playerData.name, pokemon: playerData.pokemon,
          level: playerData.level, gold: playerData.gold,
          kills: playerData.kills, region: playerData.region,
          gameData: playerData.gameData,
        });
      }
      broadcastAll('player_update', playerData);
      break;

    case 'chat':
      if (msg.data && msg.data.text) {
        const text = msg.data.text.slice(0, 200); // 截断超长消息
        const chatMsg = addChatMessage(playerData.name, text, 'chat');
        broadcastAll('chat', chatMsg);
      }
      break;

    case 'ping':
      ws.send(JSON.stringify({ type: 'pong', time: Date.now() }));
      break;

    case 'battle_result':
      // 战斗结果广播
      broadcastAll('battle_event', {
        player: playerData.name,
        ...msg.data,
      });
      break;

    case 'catch':
      // 捕获宝可梦广播
      broadcastAll('catch_event', {
        player: playerData.name,
        pokemon: msg.data.pokemon,
        shiny: msg.data.shiny || false,
      });
      break;

    case 'set_name':
      if (msg.data && msg.data.name && msg.data.name.length <= 16) {
        const oldName = playerData.name;
        const newName = msg.data.name.trim();
        if (oldName === newName) break; // 名字没变，跳过
        playerData.name = newName;
        playerNames.set(playerData.id, newName); // 同步更新名字映射
        // 更新 Boss 伤害记录中的名字关联
        if (currentBoss && currentBoss.attackers) {
          // 检查是否有同名旧记录需要合并
          const sameNameEntries = Object.entries(currentBoss.attackers)
            .filter(([id]) => playerNames.get(id) === newName && id !== playerData.id);
          if (sameNameEntries.length > 0) {
            const totalOldDmg = sameNameEntries.reduce((sum, [, dmg]) => sum + dmg, 0);
            sameNameEntries.forEach(([id]) => delete currentBoss.attackers[id]);
            if (!currentBoss.attackers[playerData.id]) currentBoss.attackers[playerData.id] = 0;
            currentBoss.attackers[playerData.id] += totalOldDmg;
          }
        }
        addChatMessage('系统', `${oldName} 改名为 ${playerData.name}`, 'system');
        broadcastAll('chat', { name: '系统', text: `${oldName} 改名为 ${playerData.name}`, type: 'system', time: Date.now() });
        broadcastAll('player_list', getPlayerList());
      }
      break;

    case 'boss_join':
      if (currentBoss && currentBoss.hp > 0) {
        bossJoined.add(playerData.id);
        saveBossJoined();
        console.log(`[BOSS] ${playerData.name} 加入Boss战`);
        ws.send(JSON.stringify({ type: 'boss_joined', data: { playerId: playerData.id }, time: Date.now() }));
      }
      break;

    case 'boss_leave':
      bossJoined.delete(playerData.id);
      saveBossJoined();
      console.log(`[BOSS] ${playerData.name} 退出Boss战`);
      break;

    case 'boss_attack':
      if (msg.data && msg.data.damage) {
        console.log(`[BOSS] ${playerData.name} 造成 ${msg.data.damage} 伤害, Boss HP: ${currentBoss?.hp}/${currentBoss?.maxHp}`);
        // 记录玩家最近一次攻击伤害（用于离线计算）
        playerLastAttackDmg.set(playerData.id, msg.data.damage);
        const result = attackBoss(playerData.id, msg.data.damage);
        if (result.error) {
          ws.send(JSON.stringify({ type: 'boss_error', data: { error: result.error }, time: Date.now() }));
        } else {
          ws.send(JSON.stringify({ type: 'boss_attack_result', data: { damage: result.damage, baseDamage: result.baseDamage, teamBonus: result.teamBonus }, time: Date.now() }));
        }
      }
      break;

    case 'boss_info':
      // 查询当前 Boss 状态
      if (currentBoss) {
        ws.send(JSON.stringify({
          type: 'boss_info',
          data: {
            name: currentBoss.name,
            hp: currentBoss.hp,
            maxHp: currentBoss.maxHp,
            atk: currentBoss.atk,
            sprite: currentBoss.sprite,
            level: currentBoss.level,
            reward: currentBoss.reward,
          },
          time: Date.now()
        }));
      }
      break;

    // ============ 组队 ============
    case 'team_create':
      console.log(`[TEAM] Handling team_create: data=${JSON.stringify(msg.data)}`);
      if (msg.data && msg.data.name) {
        const result = createTeam(playerData.id, msg.data.name);
        console.log(`[TEAM] createTeam result: ${JSON.stringify(result)}`);
        if (result.error) {
          ws.send(JSON.stringify({ type: 'error', data: { error: result.error }, time: Date.now() }));
        } else {
          ws.send(JSON.stringify({ type: 'team_created', data: result.team, time: Date.now() }));
        }
      } else {
        console.log('[TEAM] No name in data');
        ws.send(JSON.stringify({ type: 'error', data: { error: '请输入队伍名称' }, time: Date.now() }));
      }
      break;

    case 'team_join':
      if (msg.data && msg.data.teamId) {
        const result = joinTeam(playerData.id, msg.data.teamId);
        if (result.error) {
          ws.send(JSON.stringify({ type: 'error', data: { error: result.error }, time: Date.now() }));
        } else {
          ws.send(JSON.stringify({ type: 'team_joined', data: result.team, time: Date.now() }));
        }
      }
      break;

    case 'team_leave':
      {
        const result = leaveTeam(playerData.id);
        if (result.error) {
          ws.send(JSON.stringify({ type: 'error', data: { error: result.error }, time: Date.now() }));
        } else {
          ws.send(JSON.stringify({ type: 'team_left', data: { teamId: result.team ? result.team.id : null }, time: Date.now() }));
        }
      }
      break;

    case 'team_list':
      {
        const list = [];
        teams.forEach(t => {
          const memberDetails = t.members.map(mid => ({
            id: mid,
            name: playerNames.get(mid) || findPlayerById(mid)?.name || '未知'
          }));
          list.push({ id: t.id, name: t.name, leaderId: t.leaderId, members: t.members, memberDetails, memberCount: t.members.length });
        });
        ws.send(JSON.stringify({ type: 'team_list', data: list, time: Date.now() }));
      }
      break;

    case 'team_invite':
      // 邀请玩家加入队伍
      if (msg.data && msg.data.playerId) {
        const targetId = msg.data.playerId;
        let myTeamId = null;
        teams.forEach((t, tid) => {
          if (t.members.includes(playerData.id)) myTeamId = tid;
        });
        if (!myTeamId) {
          ws.send(JSON.stringify({ type: 'error', data: { error: '你还没有队伍' }, time: Date.now() }));
        } else {
          const team = teams.get(myTeamId);
          if (team.members.length >= 4) {
            ws.send(JSON.stringify({ type: 'error', data: { error: '队伍已满（最多4人）' }, time: Date.now() }));
          } else {
            // 发送邀请给目标玩家
            sendToPlayer(targetId, 'team_invite', {
              from: playerData.id,
              fromName: playerData.name,
              teamId: myTeamId,
              teamName: team.name,
            });
            ws.send(JSON.stringify({ type: 'error', data: { error: '邀请已发送' }, time: Date.now() }));
          }
        }
      }
      break;

    case 'team_accept':
      // 接受队伍邀请
      if (msg.data && msg.data.teamId) {
        const result = joinTeam(playerData.id, msg.data.teamId);
        if (result.error) {
          ws.send(JSON.stringify({ type: 'error', data: { error: result.error }, time: Date.now() }));
        } else {
          ws.send(JSON.stringify({ type: 'team_joined', data: result.team, time: Date.now() }));
        }
      }
      break;

    case 'team_chat':
      if (msg.data && msg.data.text) {
        let myTeamId = null;
        teams.forEach((t, tid) => {
          if (t.members.includes(playerData.id)) myTeamId = tid;
        });
        if (myTeamId) {
          const team = teams.get(myTeamId);
          const chatMsg = { name: playerData.name, text: msg.data.text, teamId: myTeamId, time: Date.now() };
          team.members.forEach(mid => {
            sendToPlayer(mid, 'team_chat', chatMsg);
          });
        }
      }
      break;

    // ============ 私聊 ============
    case 'private_chat':
      if (msg.data && msg.data.targetId && msg.data.text) {
        const sent = sendToPlayer(msg.data.targetId, 'private_chat', {
          from: playerData.id,
          fromName: playerData.name,
          text: msg.data.text,
        });
        if (sent) {
          ws.send(JSON.stringify({ type: 'private_chat_sent', data: { to: msg.data.targetId, text: msg.data.text }, time: Date.now() }));
        } else {
          ws.send(JSON.stringify({ type: 'error', data: { error: '对方不在线' }, time: Date.now() }));
        }
      }
      break;

    // ============ 好友 ============
    case 'friend_add':
      if (msg.data && msg.data.targetId) {
        const result = sendFriendRequest(playerData.id, msg.data.targetId);
        if (result.error) {
          ws.send(JSON.stringify({ type: 'error', data: { error: result.error }, time: Date.now() }));
        } else {
          ws.send(JSON.stringify({ type: 'friend_request_sent', data: { to: msg.data.targetId }, time: Date.now() }));
        }
      }
      break;

    case 'friend_respond':
      if (msg.data && msg.data.fromId && msg.data.accept !== undefined) {
        respondFriendRequest(playerData.id, msg.data.fromId, msg.data.accept);
      }
      break;

    case 'friend_list':
      {
        const list = getFriendList(playerData.id);
        ws.send(JSON.stringify({ type: 'friend_list', data: list, time: Date.now() }));
      }
      break;
  }
}

function addChatMessage(name, text, type = 'chat') {
  const msg = { name, text, type, time: Date.now() };
  chatHistory.push(msg);
  if (chatHistory.length > MAX_CHAT) chatHistory.shift();
  // 节流：每10条消息存一次盘
  if (chatHistory.length % 10 === 0) saveChatHistory();
  return msg;
}

function getPlayerList() {
  const list = [];
  const seenNames = new Set();
  for (const [, data] of players) {
    if (seenNames.has(data.name)) continue;
    seenNames.add(data.name);
    list.push(data);
  }
  return list;
}

// 根据 playerId 查找 WebSocket 连接
function findWsByPlayerId(playerId) {
  for (const [ws, data] of players) {
    if (data.id === playerId && ws.readyState === 1) return ws;
  }
  return null;
}

// 根据 playerId 查找玩家数据
function findPlayerById(playerId) {
  for (const [, data] of players) {
    if (data.id === playerId) return data;
  }
  return null;
}

function findPlayerByName(name) {
  for (const [, data] of players) {
    if (data.name === name) return data;
  }
  return null;
}

// 发送给指定玩家
function sendToPlayer(playerId, type, data) {
  const ws = findWsByPlayerId(playerId);
  if (ws) {
    ws.send(JSON.stringify({ type, data, time: Date.now() }));
    return true;
  }
  return false;
}

// ============ 组队 ============
function createTeam(playerId, teamName) {
  console.log(`[TEAM] createTeam called: playerId=${playerId}, name=${teamName}`);
  const playerData = findPlayerById(playerId);
  if (!playerData) { console.log('[TEAM] player not found'); return { error: '玩家不存在' }; }
  
  // 检查是否已在队伍中
  for (const [, team] of teams) {
    if (team.members.includes(playerId)) {
      console.log('[TEAM] already in team');
      return { error: '你已在队伍中' };
    }
  }
  
  const teamId = `t${++teamIdCounter}`;
  const team = {
    id: teamId,
    name: teamName || `${playerData.name}的队伍`,
    leaderId: playerId,
    members: [playerId],
    createdAt: Date.now(),
  };
  teams.set(teamId, team);
  console.log(`[TEAM] created: ${teamId} "${team.name}"`);
  
  broadcastAll('team_update', { type: 'created', team });
  addChatMessage('系统', `${playerData.name} 创建了队伍「${team.name}」`, 'system');
  
  return { team };
}

function joinTeam(playerId, teamId) {
  const playerData = findPlayerById(playerId);
  if (!playerData) return { error: '玩家不存在' };
  
  const team = teams.get(teamId);
  if (!team) return { error: '队伍不存在' };
  if (team.members.length >= 4) return { error: '队伍已满（最多4人）' };
  if (team.members.includes(playerId)) return { error: '你已在队伍中' };
  
  // 检查是否已在其他队伍
  for (const [tid, t] of teams) {
    if (tid !== teamId && t.members.includes(playerId)) {
      return { error: '你已在其他队伍中' };
    }
  }
  
  team.members.push(playerId);
  saveTeams();
  broadcastAll('team_update', { type: 'joined', team, playerId, playerName: playerData.name });
  addChatMessage('系统', `${playerData.name} 加入了「${team.name}」`, 'system');
  
  return { team };
}

// 恢复队伍成员关系：根据名字替换旧 playerId
function restoreTeamMembership(newPlayerId, playerName) {
  for (const [teamId, team] of teams) {
    const oldIdx = team.members.findIndex(mid => {
      const name = playerNames.get(mid);
      return name === playerName && mid !== newPlayerId;
    });
    if (oldIdx >= 0) {
      const oldId = team.members[oldIdx];
      console.log(`[恢复] ${playerName} 重连，队伍 ${team.name} 中旧ID ${oldId} → ${newPlayerId}`);
      team.members[oldIdx] = newPlayerId;
      if (team.leaderId === oldId) team.leaderId = newPlayerId;
      saveTeams();
      // 合并 Boss 伤害
      if (currentBoss && currentBoss.attackers) {
        if (currentBoss.attackers[oldId]) {
          if (!currentBoss.attackers[newPlayerId]) currentBoss.attackers[newPlayerId] = 0;
          currentBoss.attackers[newPlayerId] += currentBoss.attackers[oldId];
          delete currentBoss.attackers[oldId];
        }
      }
    }
  }
}

function leaveTeam(playerId) {
  const playerData = findPlayerById(playerId);
  for (const [teamId, team] of teams) {
    const idx = team.members.indexOf(playerId);
    if (idx >= 0) {
      team.members.splice(idx, 1);
      if (team.members.length === 0) {
        teams.delete(teamId);
        saveTeams();
        broadcastAll('team_update', { type: 'disbanded', teamId });
        addChatMessage('系统', `「${team.name}」已解散`, 'system');
      } else {
        if (team.leaderId === playerId) {
          team.leaderId = team.members[0];
        }
        saveTeams();
        broadcastAll('team_update', { type: 'left', team, playerId });
        addChatMessage('系统', `${playerData.name} 离开了「${team.name}」`, 'system');
      }
      return { team: team.members.length > 0 ? team : null };
    }
  }
  return { error: '你不在任何队伍中' };
}

// 玩家断线时从所有队伍中移除
function cleanPlayerFromTeams(playerId) {
  for (const [teamId, team] of teams) {
    const idx = team.members.indexOf(playerId);
    if (idx >= 0) {
      team.members.splice(idx, 1);
      if (team.members.length === 0) {
        teams.delete(teamId);
        broadcastAll('team_update', { type: 'disbanded', teamId });
      } else {
        if (team.leaderId === playerId) {
          team.leaderId = team.members[0];
        }
        broadcastAll('team_update', { type: 'left', team, playerId });
      }
    }
  }
}

// ============ 好友 ============
function sendFriendRequest(fromId, toId) {
  const fromData = findPlayerById(fromId);
  if (!fromData) return { error: '你不在线' };
  // 目标玩家可以在线或离线（通过名字查找）
  const toName = findPlayerById(toId)?.name || playerNames.get(toId) || null;
  if (!toName) return { error: '玩家不存在' };
  if (fromId === toId) return { error: '不能加自己' };
  if (fromData.name === toName) return { error: '不能加自己' };
  
  // 检查是否已是好友（按名字查）
  if (friendships.has(fromData.name) && friendships.get(fromData.name).has(toName)) {
    return { error: '已经是好友了' };
  }
  
  // 检查是否有待处理的请求（按名字）
  const existing = friendRequests.find(r => r.fromName === fromData.name && r.toName === toName && r.status === 'pending');
  if (existing) return { error: '已发送过好友请求' };
  
  const request = { fromName: fromData.name, toName: toName, fromId, toId, status: 'pending', time: Date.now() };
  friendRequests.push(request);
  saveFriendRequests();
  
  sendToPlayer(toId, 'friend_request', { from: fromId, fromName: fromData.name });
  return { success: true };
}

function respondFriendRequest(toId, fromId, accept) {
  const toData = findPlayerById(toId);
  if (!toData) return { error: '你不在线' };
  
  // 通过请求中的名字查找，不要求发送方在线
  const req = friendRequests.find(r => r.fromId === fromId && r.toId === toId && r.status === 'pending');
  if (!req) return { error: '请求不存在或已处理' };
  
  req.status = accept ? 'accepted' : 'rejected';
  saveFriendRequests();
  
  if (accept) {
    if (!friendships.has(req.fromName)) friendships.set(req.fromName, new Set());
    if (!friendships.has(req.toName)) friendships.set(req.toName, new Set());
    friendships.get(req.fromName).add(req.toName);
    friendships.get(req.toName).add(req.fromName);
    saveFriendships();
    
    sendToPlayer(fromId, 'friend_accepted', { playerId: toId, playerName: toData.name });
    sendToPlayer(toId, 'friend_accepted', { playerId: fromId, playerName: req.fromName });
  }
  
  return { success: true };
}

function getFriendList(playerId) {
  const data = findPlayerById(playerId);
  if (!data) return [];
  const friends = friendships.get(data.name);
  if (!friends) return [];
  const list = [];
  friends.forEach(fname => {
    const online = findPlayerByName(fname);
    list.push({ id: online?.id || '', name: fname, online: !!online });
  });
  return list;
}

// 心跳检测
setInterval(() => {
  wss.clients.forEach(ws => {
    if (ws.isAlive === false) {
      ws.terminate();
      return;
    }
    ws.isAlive = false;
    ws.ping();
  });
}, HEARTBEAT_INTERVAL);

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`🔌 联机服务器已启动: ws://0.0.0.0:${PORT}`);
  console.log(`📊 状态: http://0.0.0.0:${PORT}/health`);
  loadFriendships();
loadTeams();
loadFriendRequests();
loadChatHistory();
loadBossJoined();
  // 生成第一个世界 Boss
  spawnBoss();
});

// 优雅关闭：保存所有数据
process.on('SIGTERM', () => {
  console.log('[关闭] 保存数据...');
  saveFriendships();
  saveTeams();
  saveFriendRequests();
  saveChatHistory();
  saveBossJoined();
  process.exit(0);
});
process.on('SIGINT', () => {
  console.log('[关闭] 保存数据...');
  saveFriendships();
  saveTeams();
  saveFriendRequests();
  saveChatHistory();
  process.exit(0);
});