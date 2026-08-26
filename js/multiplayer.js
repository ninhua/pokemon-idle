// ============================================================
// 口袋挂机 - 联机客户端模块
// 连接到 WebSocket 服务器，实现多人联机
// ============================================================

class MultiplayerClient {
  constructor() {
    this.ws = null;
    this.connected = false;
    this.playerId = null;
    this.playerName = localStorage.getItem('mp_name') || '训练师';
    // 持久化玩家 ID：首次访问生成 UUID，旧格式(pN)自动升级
    let savedId = localStorage.getItem('mp_playerId');
    if (!savedId || /^p\d+$/.test(savedId)) {
      savedId = crypto.randomUUID ? crypto.randomUUID() : 
        'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
          const r = Math.random() * 16 | 0;
          return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
        });
      localStorage.setItem('mp_playerId', savedId);
    }
    this.serverUrl = `ws://${location.hostname}:${location.port || '8081'}`;
    this.onlinePlayers = [];
    this.chatMessages = [];
    this.reconnectTimer = null;
    this.pingTimer = null;
    
    // 回调
    this.onPlayerListUpdate = null;
    this.onChatMessage = null;
    this.onBattleEvent = null;
    this.onCatchEvent = null;
    this.onBossUpdate = null;
    this.onBossDefeated = null;
    this.onTeamUpdate = null;
    this.onTeamChat = null;
    this.onTeamInvite = null;
    this.onPrivateChat = null;
    this.onFriendRequest = null;
    this.onFriendAccepted = null;
    this.onConnect = null;
    this.onDisconnect = null;
  }

  connect(url) {
    if (url) this.serverUrl = url;
    if (this.ws) this.ws.close();
    
    console.log(`[联机] 连接中... ${this.serverUrl}`);
    
    try {
      this.ws = new WebSocket(this.serverUrl);
    } catch(e) {
      console.error('[联机] 连接失败:', e);
      this._scheduleReconnect();
      return;
    }

    this.ws.onopen = () => {
      console.log('[联机] ✅ 已连接');
      this.connected = true;
      this._startPing();
      // 发送重连信息，包含名字、游戏状态、持久化 playerId
      const state = window.gameCore?.gameState;
      const savedId = localStorage.getItem('mp_playerId');
      this.send('reconnect', { 
        name: this.playerName,
        playerId: savedId || undefined,
        level: state?.playerLevel || 1,
        pokemon: state?.uniquePokemon || 0,
        gold: state?.gold || 0,
        kills: state?.totalKills || 0,
        region: state?.currentRegion || '丰缘',
      });
      if (this.onConnect) this.onConnect();
    };

    this.ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        this._handleMessage(msg);
      } catch(e) {
        console.error('[联机] 消息解析失败:', e);
      }
    };

    this.ws.onclose = () => {
      console.log('[联机] ❌ 断开连接');
      this.connected = false;
      this._stopPing();
      if (this.onDisconnect) this.onDisconnect();
      this._scheduleReconnect();
    };

    this.ws.onerror = (err) => {
      console.error('[联机] 连接错误');
    };
  }

  disconnect() {
    this._stopPing();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.ws) this.ws.close();
    this.connected = false;
  }

  _scheduleReconnect() {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.connected) {
        console.log('[联机] 重连中...');
        this.connect();
      }
    }, 5000);
  }

  _startPing() {
    this._stopPing();
    this.pingTimer = setInterval(() => {
      if (this.connected) this.send('ping');
    }, 20000);
  }

  _stopPing() {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  _handleMessage(msg) {
    switch(msg.type) {
      case 'welcome':
        this.playerId = msg.data.playerId;
        localStorage.setItem('mp_playerId', msg.data.playerId);
        this.playerName = msg.data.name || this.playerName;
        this.chatMessages = msg.data.chatHistory || [];
        console.log(`[联机] 欢迎! ID:${this.playerId} 在线: ${msg.data.onlineCount} 人`);
        // 初始化 Boss 状态
        if (msg.data.boss && this.onBossUpdate) {
          this._bossCache = msg.data.boss;
          this.onBossUpdate(msg.data.boss);
        }
        // 渲染聊天历史
        if (msg.data.chatHistory && msg.data.chatHistory.length > 0) {
          if (this.onChatMessage) {
            msg.data.chatHistory.forEach(m => this.onChatMessage(m));
          }
        }
        break;

      case 'reconnected':
        this.playerId = msg.data.playerId;
        localStorage.setItem('mp_playerId', msg.data.playerId);
        this.playerName = msg.data.name || this.playerName;
        console.log(`[联机] 重连成功! ID:${this.playerId}`);
        // 处理好友列表
        if (msg.data.friends && this.onFriendAccepted) {
          this.onFriendAccepted({ type: 'list', friends: msg.data.friends });
        }
        // 恢复队伍状态
        if (msg.data.team && this.onTeamUpdate) {
          this.onTeamUpdate({ type: 'reconnected', team: msg.data.team });
        }
        // 处理离线奖励
        if (msg.data.offlineRewards && msg.data.offlineRewards.length > 0) {
          const total = msg.data.offlineRewards.reduce((s, r) => s + r.reward, 0);
          console.log(`[联机] 离线奖励: ${total.toLocaleString()} 金币`);
          if (window.gameCore) {
            window.gameCore.addGold(total);
            window.gameCore.save();
          }
          if (typeof showMPToast === 'function') showMPToast(`离线挂机 Boss 获得 ${total.toLocaleString()} 金币!`);
        }
        // 如果服务器记录了 Boss 参战状态，通知客户端恢复
        if (msg.data.bossJoined && this.onBossJoined) {
          this.onBossJoined({ playerId: this.playerId });
        }
        break;
      
      case 'offline_rewards':
        // 离线 Boss 奖励（独立消息）
        if (msg.data && msg.data.rewards) {
          const total = msg.data.rewards.reduce((s, r) => s + r.reward, 0);
          console.log(`[联机] 离线奖励: ${total.toLocaleString()} 金币`);
          if (window.gameCore) {
            window.gameCore.addGold(total);
            window.gameCore.save();
          }
          if (typeof showMPToast === 'function') showMPToast(`离线挂机 Boss 获得 ${total.toLocaleString()} 金币!`);
        }
        break;

      case 'player_list':
        this.onlinePlayers = msg.data;
        if (this.onPlayerListUpdate) this.onPlayerListUpdate(msg.data);
        break;

      case 'player_online':
        console.log(`[联机] ${msg.data.name} 上线`);
        if (this.onPlayerListUpdate) this.onPlayerListUpdate(null);
        break;

      case 'player_offline':
        console.log(`[联机] ${msg.data.id} 下线`);
        if (this.onPlayerListUpdate) this.onPlayerListUpdate(null);
        break;

      case 'player_update':
        // 更新某个玩家的状态
        const idx = this.onlinePlayers.findIndex(p => p.id === msg.data.id);
        if (idx >= 0) {
          this.onlinePlayers[idx] = msg.data;
        } else {
          this.onlinePlayers.push(msg.data);
        }
        if (this.onPlayerListUpdate) this.onPlayerListUpdate(this.onlinePlayers);
        break;

      case 'chat':
        this.chatMessages.push(msg.data);
        if (this.onChatMessage) this.onChatMessage(msg.data);
        break;

      case 'battle_event':
        if (this.onBattleEvent) this.onBattleEvent(msg.data);
        break;

      case 'catch_event':
        if (this.onCatchEvent) this.onCatchEvent(msg.data);
        break;

      case 'boss_spawn':
      case 'boss_info':
        this._bossCache = msg.data;
        if (this.onBossUpdate) this.onBossUpdate(msg.data);
        // 重连后自动恢复 Boss 战
        if (msg.data && msg.data.hp > 0 && typeof window !== 'undefined' && window._bossAutoJoin && !window.bossHijackActive) {
          setTimeout(() => {
            this.joinBoss();
            if (typeof toggleBossBattle === 'function') {
              toggleBossBattle();
            }
          }, 500);
        }
        // 自动加入下一个 Boss（如果之前点击了挑战）
        if (msg.type === 'boss_spawn' && typeof window !== 'undefined' && window._bossAutoJoin) {
          setTimeout(() => {
            this.joinBoss();
            if (typeof toggleBossBattle === 'function' && !window.bossHijackActive) {
              toggleBossBattle();
            }
          }, 500);
        }
        break;

      case 'boss_damage':
        if (this.onBossUpdate) {
          // 从 attackers 数组中查找自己的伤害，而不是只依赖 msg.data.playerId
          const myAttacker = (msg.data.attackers || []).find(a => a.playerId === this.playerId);
          this.onBossUpdate({
            name: msg.data.bossName || this._bossCache?.name || '???',
            hp: msg.data.bossHp,
            maxHp: msg.data.bossMaxHp,
            sprite: this._bossCache?.sprite || '',
            level: this._bossCache?.level || 1,
            reward: this._bossCache?.reward || 0,
            attackers: msg.data.attackers || [],
            myDamage: myAttacker ? myAttacker.damage : 0,
          });
        }
        break;

      case 'boss_defeated':
        if (this.onBossDefeated) this.onBossDefeated(msg.data);
        break;

      case 'boss_attack_result':
        const bonus = msg.data.teamBonus || 0;
        const msg2 = bonus > 0 ? `⚔ 造成 ${msg.data.damage.toLocaleString()} 伤害 (组队+${bonus}%)` : `⚔ 造成 ${msg.data.damage.toLocaleString()} 伤害`;
        console.log(`[联机] ${msg2}`);
        if (this.onBossAttackResult) this.onBossAttackResult(msg.data);
        break;

      case 'boss_error':
        console.log(`[联机] Boss 错误: ${msg.data.error}`);
        break;

      case 'team_update':
      case 'team_created':
      case 'team_joined':
      case 'team_left':
        if (this.onTeamUpdate) this.onTeamUpdate(msg.data);
        break;

      case 'team_invite':
        if (this.onTeamInvite) this.onTeamInvite(msg.data);
        break;

      case 'team_list':
        if (this.onTeamUpdate) this.onTeamUpdate({ type: 'list', teams: msg.data });
        break;

      case 'team_chat':
        if (this.onTeamChat) this.onTeamChat(msg.data);
        break;

      case 'private_chat':
        if (this.onPrivateChat) this.onPrivateChat(msg.data);
        break;

      case 'private_chat_sent':
        console.log('[联机] 私聊已发送');
        break;

      case 'friend_request':
        if (this.onFriendRequest) this.onFriendRequest(msg.data);
        break;

      case 'friend_accepted':
        if (this.onFriendAccepted) this.onFriendAccepted(msg.data);
        break;

      case 'friend_list':
        if (this.onFriendAccepted) this.onFriendAccepted({ type: 'list', friends: msg.data });
        break;

      case 'error':
        console.log(`[联机] 错误: ${msg.data.error}`);
        if (this.onError) this.onError(msg.data.error);
        break;

      case 'pong':
        break;
    }
  }

  send(type, data) {
    if (!this.connected || !this.ws) return;
    try {
      this.ws.send(JSON.stringify({ type, data }));
    } catch(e) {
      console.error('[联机] 发送失败:', e);
    }
  }

  // 更新自己的状态
  updateState(state) {
    this.send('state_update', {
      name: this.playerName,
      pokemon: state.pokemon ?? 0,
      level: state.level ?? 1,
      gold: state.gold ?? 0,
      kills: state.kills ?? 0,
      region: state.region ?? '丰缘',
      maxLevel: state.maxLevel ?? 1,
      gameData: state.gameData ?? null,
    });
  }

  // 发送聊天
  chat(text) {
    this.send('chat', { text });
  }

  // 战斗结果
  battleResult(data) {
    this.send('battle_result', data);
  }

  // 捕获
  catchPokemon(pokemon, shiny) {
    this.send('catch', { pokemon, shiny });
  }

  // 设置名字
  setName(name) {
    this.playerName = name;
    localStorage.setItem('mp_name', name);
    this.send('set_name', { name });
  }

  // 攻击 Boss
  attackBoss(damage) {
    this.send('boss_attack', { damage });
  }

  // 加入 Boss 战
  joinBoss() {
    this.send('boss_join');
  }

  // 退出 Boss 战
  leaveBoss() {
    this.send('boss_leave');
  }

  // 查询 Boss 信息
  getBossInfo() {
    this.send('boss_info');
  }

  // ========== 组队 ==========
  createTeam(name) {
    this.send('team_create', { name });
  }
  inviteToTeam(playerId) {
    this.send('team_invite', { playerId });
  }
  acceptTeamInvite(teamId) {
    this.send('team_accept', { teamId });
  }
  joinTeam(teamId) {
    this.send('team_join', { teamId });
  }
  leaveTeam() {
    this.send('team_leave');
  }
  getTeamList() {
    this.send('team_list');
  }
  teamChat(text) {
    this.send('team_chat', { text });
  }

  // ========== 私聊 ==========
  privateChat(targetId, text) {
    this.send('private_chat', { targetId, text });
  }

  // ========== 好友 ==========
  addFriend(targetId) {
    this.send('friend_add', { targetId });
  }
  respondFriend(fromId, accept) {
    this.send('friend_respond', { fromId, accept });
  }
  getFriendList() {
    this.send('friend_list');
  }
}

// 全局实例
window.multiplayer = new MultiplayerClient();