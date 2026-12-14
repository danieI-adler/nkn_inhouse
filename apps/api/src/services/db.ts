import fs from 'fs';
import path from 'path';
import { Pool } from 'pg';
import { PlayerProfile, ValorantPlayerProfile, MatchData, GameMode, ValGameMode } from '@nkn/shared';

const DATA_DIR = path.resolve(__dirname, '../../../data');
const PLAYERS_FILE = path.join(DATA_DIR, 'players.json');
const VAL_PLAYERS_FILE = path.join(DATA_DIR, 'val_players.json');
const LSSON_PLAYERS_FILE = path.join(DATA_DIR, 'lsson_players.json');
const MATCHES_FILE = path.join(DATA_DIR, 'matches.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

export interface LssonPlayerProfile {
  discordId: string;
  displayName: string;
  wins: number;
  losses: number;
  matchesPlayed: number;
}

export interface ServerSettings {
  waitingRoomVoiceId?: string;
  queueChannelId?: string;
  queueMessageId?: string;
  queueMode?: GameMode;
  rankingChannelId?: string;
  rankingMessageId?: string;
  // Configurações da Fila de Valorant
  valQueueChannelId?: string;
  valQueueMessageId?: string;
  valQueueMode?: ValGameMode;
  valRankingChannelId?: string;
  valRankingMessageId?: string;
  // Configurações da Fila Lsson (servidor dedicado)
  lssonQueueChannelId?: string;
  lssonQueueMessageId?: string;
  lssonRankingChannelId?: string;
  lssonRankingMessageId?: string;
}

export class DatabaseService {
  private players: Map<string, PlayerProfile> = new Map();
  private valPlayers: Map<string, ValorantPlayerProfile> = new Map();
  private lssonPlayers: Map<string, LssonPlayerProfile> = new Map();
  private matches: Map<string, MatchData> = new Map();
  private settings: ServerSettings = {};
  private pool: Pool | null = null;
  private isSupabaseConnected = false;

  constructor() {
    this.ensureDirectoryExists();
    this.loadLocal();
  }

  public async init(): Promise<void> {
    await this.initPostgres();
  }

  private ensureDirectoryExists() {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
  }

  private loadLocal() {
    try {
      if (fs.existsSync(PLAYERS_FILE)) {
        const raw = fs.readFileSync(PLAYERS_FILE, 'utf-8');
        const list: PlayerProfile[] = JSON.parse(raw);
        list.forEach((p) => this.players.set(p.discordId, p));
      }
    } catch (e) {
      console.error('[DB Local] Erro ao ler players.json:', e);
    }

    try {
      if (fs.existsSync(VAL_PLAYERS_FILE)) {
        const raw = fs.readFileSync(VAL_PLAYERS_FILE, 'utf-8');
        const list: ValorantPlayerProfile[] = JSON.parse(raw);
        list.forEach((p) => this.valPlayers.set(p.discordId, p));
      }
    } catch (e) {
      console.error('[DB Local] Erro ao ler val_players.json:', e);
    }

    try {
      if (fs.existsSync(LSSON_PLAYERS_FILE)) {
        const raw = fs.readFileSync(LSSON_PLAYERS_FILE, 'utf-8');
        const list: LssonPlayerProfile[] = JSON.parse(raw);
        list.forEach((p) => this.lssonPlayers.set(p.discordId, p));
      }
    } catch (e) {
      console.error('[DB Local] Erro ao ler lsson_players.json:', e);
    }

    try {
      if (fs.existsSync(MATCHES_FILE)) {
        const raw = fs.readFileSync(MATCHES_FILE, 'utf-8');
        const list: MatchData[] = JSON.parse(raw);
        list.forEach((m) => this.matches.set(m.id, m));
      }
    } catch (e) {
      console.error('[DB Local] Erro ao ler matches.json:', e);
    }

    try {
      if (fs.existsSync(SETTINGS_FILE)) {
        const raw = fs.readFileSync(SETTINGS_FILE, 'utf-8');
        this.settings = JSON.parse(raw);
      }
    } catch (e) {
      console.error('[DB Local] Erro ao ler settings.json:', e);
    }
  }

  private async initPostgres() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      console.log('ℹ️ DATABASE_URL não definida. Operando em modo armazenamento local.');
      return;
    }

    try {
      this.pool = new Pool({
        connectionString,
        ssl: { rejectUnauthorized: false }, // Necessário para Supabase Transaction Pooler
        max: 10,
      });

      // Testar conexão
      const res = await this.pool.query('SELECT NOW()');
      console.log('⚡ Conexão com Supabase PostgreSQL estabelecida com sucesso:', res.rows[0].now);
      this.isSupabaseConnected = true;

      // Carregar dados existentes do Supabase para a memória
      await this.syncFromPostgres();
    } catch (err: any) {
      console.error('⚠️ Falha ao conectar ao Supabase PostgreSQL. Mantendo armazenamento local:', err.message);
    }
  }

  private async syncFromPostgres() {
    if (!this.pool) return;

    try {
      // 1. Carregar Jogadores
      const pRes = await this.pool.query('SELECT * FROM players');
      for (const row of pRes.rows) {
        const d = (typeof row.data === 'string' ? JSON.parse(row.data) : row.data) || {};
        const p: PlayerProfile = {
          id: row.id,
          discordId: row.discord_id,
          discordTag: row.discord_tag || d.discordTag || row.riot_game_name,
          riotGameName: row.riot_game_name,
          riotTagLine: row.riot_tag_line,
          puuid: row.puuid || d.puuid,
          riotRankTier: row.riot_rank_tier || d.riotRankTier,
          riotRankDivision: row.riot_rank_division || d.riotRankDivision,
          riotLp: row.riot_lp ?? d.riotLp ?? 0,
          internalMmr: Number(row.internal_mmr || d.internalMmr || 1200),
          matchesPlayed: Number(row.matches_played ?? d.matchesPlayed ?? 0),
          wins: Number(row.wins ?? d.wins ?? 0),
          losses: Number(row.losses ?? d.losses ?? 0),
          registeredLanes: Array.isArray(row.registered_lanes) && row.registered_lanes.length > 0
            ? row.registered_lanes
            : (Array.isArray(d.registeredLanes) && d.registeredLanes.length > 0 ? d.registeredLanes : ['FILL']),
          topChampions: d.topChampions || [],
          laneStats: d.laneStats || {},
          championStats: d.championStats || {},
        };
        if (p.discordId) {
          this.players.set(p.discordId, p);
        }
      }

      // Se temos jogadores locais que ainda não estão no Postgres, subir
      for (const p of this.players.values()) {
        await this.pool.query(
          `INSERT INTO players (id, discord_id, discord_tag, riot_game_name, riot_tag_line, puuid, riot_rank_tier, riot_rank_division, riot_lp, internal_mmr, matches_played, wins, losses, registered_lanes, data, updated_at) 
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NOW()) 
           ON CONFLICT (discord_id) DO UPDATE SET 
             discord_tag = EXCLUDED.discord_tag, riot_game_name = EXCLUDED.riot_game_name, riot_tag_line = EXCLUDED.riot_tag_line, 
             puuid = EXCLUDED.puuid, riot_rank_tier = EXCLUDED.riot_rank_tier, riot_rank_division = EXCLUDED.riot_rank_division, 
             riot_lp = EXCLUDED.riot_lp, internal_mmr = EXCLUDED.internal_mmr, matches_played = EXCLUDED.matches_played, 
             wins = EXCLUDED.wins, losses = EXCLUDED.losses, registered_lanes = EXCLUDED.registered_lanes, 
             data = EXCLUDED.data, updated_at = NOW()`,
          [
            p.discordId, p.discordId, p.discordTag || null, p.riotGameName || null, p.riotTagLine || null,
            p.puuid || null, p.riotRankTier || null, p.riotRankDivision || null, p.riotLp || 0,
            p.internalMmr || 1200, p.matchesPlayed || 0, p.wins || 0, p.losses || 0,
            p.registeredLanes || ['FILL'], JSON.stringify(p),
          ]
        );
      }

      // 2. Carregar Partidas
      const mRes = await this.pool.query('SELECT data FROM matches');
      for (const row of mRes.rows) {
        const m = row.data as MatchData;
        if (m && m.id) {
          this.matches.set(m.id, m);
        }
      }

      // 3. Carregar Configurações
      const sRes = await this.pool.query("SELECT value FROM server_settings WHERE key = 'settings'");
      if (sRes.rows.length > 0) {
        this.settings = sRes.rows[0].value;
      } else if (this.settings.waitingRoomVoiceId) {
        await this.pool.query(
          "INSERT INTO server_settings (key, value) VALUES ('settings', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
          [JSON.stringify(this.settings)]
        );
      }

      // 4. Carregar Ranking da Fila Lsson
      const lssonRes = await this.pool.query("SELECT value FROM server_settings WHERE key = 'lsson_players'");
      if (lssonRes.rows.length > 0 && Array.isArray(lssonRes.rows[0].value)) {
        for (const p of lssonRes.rows[0].value as LssonPlayerProfile[]) {
          if (p && p.discordId) {
            this.lssonPlayers.set(p.discordId, p);
          }
        }
      } else if (this.lssonPlayers.size > 0) {
        await this.pool.query(
          "INSERT INTO server_settings (key, value, updated_at) VALUES ('lsson_players', $1, NOW()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()",
          [JSON.stringify(Array.from(this.lssonPlayers.values()))]
        );
      }

      console.log(`✅ Supabase sincronizado: ${this.players.size} jogadores, ${this.matches.size} partidas carregadas.`);
    } catch (err: any) {
      console.error('⚠️ Erro ao sincronizar dados com Supabase:', err.message);
    }
  }

  private saveLocalPlayers() {
    try {
      this.ensureDirectoryExists();
      const list = Array.from(this.players.values());
      fs.writeFileSync(PLAYERS_FILE, JSON.stringify(list, null, 2), 'utf-8');
    } catch (e) {
      console.error('Erro ao salvar players.json local:', e);
    }
  }

  private saveLocalValPlayers() {
    try {
      this.ensureDirectoryExists();
      const list = Array.from(this.valPlayers.values());
      fs.writeFileSync(VAL_PLAYERS_FILE, JSON.stringify(list, null, 2), 'utf-8');
    } catch (e) {
      console.error('Erro ao salvar val_players.json local:', e);
    }
  }

  private saveLocalLssonPlayers() {
    try {
      this.ensureDirectoryExists();
      const list = Array.from(this.lssonPlayers.values());
      fs.writeFileSync(LSSON_PLAYERS_FILE, JSON.stringify(list, null, 2), 'utf-8');
    } catch (e) {
      console.error('Erro ao salvar lsson_players.json local:', e);
    }
  }

  private saveLocalMatches() {
    try {
      this.ensureDirectoryExists();
      const list = Array.from(this.matches.values());
      fs.writeFileSync(MATCHES_FILE, JSON.stringify(list, null, 2), 'utf-8');
    } catch (e) {
      console.error('Erro ao salvar matches.json local:', e);
    }
  }

  private saveLocalSettings() {
    try {
      this.ensureDirectoryExists();
      fs.writeFileSync(SETTINGS_FILE, JSON.stringify(this.settings, null, 2), 'utf-8');
    } catch (e) {
      console.error('Erro ao salvar settings.json local:', e);
    }
  }

  // Métodos de Jogador
  getPlayer(discordId: string): PlayerProfile | undefined {
    return this.players.get(discordId);
  }

  async getPlayerAsync(discordId: string): Promise<PlayerProfile | undefined> {
    const cached = this.players.get(discordId);
    if (cached) return cached;

    if (this.pool && this.isSupabaseConnected) {
      try {
        const res = await this.pool.query('SELECT * FROM players WHERE discord_id = $1', [discordId]);
        if (res.rows.length > 0) {
          const row = res.rows[0];
          const d = (typeof row.data === 'string' ? JSON.parse(row.data) : row.data) || {};
          const p: PlayerProfile = {
            id: row.id,
            discordId: row.discord_id,
            discordTag: row.discord_tag || d.discordTag || row.riot_game_name,
            riotGameName: row.riot_game_name,
            riotTagLine: row.riot_tag_line,
            puuid: row.puuid || d.puuid,
            riotRankTier: row.riot_rank_tier || d.riotRankTier,
            riotRankDivision: row.riot_rank_division || d.riotRankDivision,
            riotLp: row.riot_lp ?? d.riotLp ?? 0,
            internalMmr: Number(row.internal_mmr || d.internalMmr || 1200),
            matchesPlayed: Number(row.matches_played ?? d.matchesPlayed ?? 0),
            wins: Number(row.wins ?? d.wins ?? 0),
            losses: Number(row.losses ?? d.losses ?? 0),
            registeredLanes: Array.isArray(row.registered_lanes) && row.registered_lanes.length > 0
              ? row.registered_lanes
              : (Array.isArray(d.registeredLanes) && d.registeredLanes.length > 0 ? d.registeredLanes : ['FILL']),
            topChampions: d.topChampions || [],
            laneStats: d.laneStats || {},
            championStats: d.championStats || {},
          };
          this.players.set(discordId, p);
          return p;
        }
      } catch (err: any) {
        console.error('[Supabase] Erro no getPlayerAsync:', err.message);
      }
    }

    return undefined;
  }

  setPlayer(discordId: string, profile: PlayerProfile) {
    this.players.set(discordId, profile);
    this.saveLocalPlayers();

    if (this.pool && this.isSupabaseConnected) {
      this.pool.query(
        `INSERT INTO players (id, discord_id, discord_tag, riot_game_name, riot_tag_line, puuid, riot_rank_tier, riot_rank_division, riot_lp, internal_mmr, matches_played, wins, losses, registered_lanes, data, updated_at) 
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NOW()) 
         ON CONFLICT (discord_id) DO UPDATE SET 
           discord_tag = EXCLUDED.discord_tag, riot_game_name = EXCLUDED.riot_game_name, riot_tag_line = EXCLUDED.riot_tag_line, 
           puuid = EXCLUDED.puuid, riot_rank_tier = EXCLUDED.riot_rank_tier, riot_rank_division = EXCLUDED.riot_rank_division, 
           riot_lp = EXCLUDED.riot_lp, internal_mmr = EXCLUDED.internal_mmr, matches_played = EXCLUDED.matches_played, 
           wins = EXCLUDED.wins, losses = EXCLUDED.losses, registered_lanes = EXCLUDED.registered_lanes, 
           data = EXCLUDED.data, updated_at = NOW()`,
        [
          discordId,
          discordId,
          profile.discordTag || null,
          profile.riotGameName || null,
          profile.riotTagLine || null,
          profile.puuid || null,
          profile.riotRankTier || null,
          profile.riotRankDivision || null,
          profile.riotLp || 0,
          profile.internalMmr || 1200,
          profile.matchesPlayed || 0,
          profile.wins || 0,
          profile.losses || 0,
          profile.registeredLanes || ['FILL'],
          JSON.stringify(profile),
        ]
      )
      .then(() => console.log(`[Supabase] Jogador ${profile.riotGameName || discordId} salvo com sucesso na nuvem!`))
      .catch((err) => console.error('[Supabase] Erro ao salvar jogador:', err.message));
    }
  }

  async setPlayerAsync(discordId: string, profile: PlayerProfile): Promise<void> {
    this.players.set(discordId, profile);
    this.saveLocalPlayers();

    if (this.pool && this.isSupabaseConnected) {
      try {
        await this.pool.query(
          `INSERT INTO players (id, discord_id, discord_tag, riot_game_name, riot_tag_line, puuid, riot_rank_tier, riot_rank_division, riot_lp, internal_mmr, matches_played, wins, losses, registered_lanes, data, updated_at) 
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NOW()) 
           ON CONFLICT (discord_id) DO UPDATE SET 
             discord_tag = EXCLUDED.discord_tag, riot_game_name = EXCLUDED.riot_game_name, riot_tag_line = EXCLUDED.riot_tag_line, 
             puuid = EXCLUDED.puuid, riot_rank_tier = EXCLUDED.riot_rank_tier, riot_rank_division = EXCLUDED.riot_rank_division, 
             riot_lp = EXCLUDED.riot_lp, internal_mmr = EXCLUDED.internal_mmr, matches_played = EXCLUDED.matches_played, 
             wins = EXCLUDED.wins, losses = EXCLUDED.losses, registered_lanes = EXCLUDED.registered_lanes, 
             data = EXCLUDED.data, updated_at = NOW()`,
          [
            discordId,
            discordId,
            profile.discordTag || null,
            profile.riotGameName || null,
            profile.riotTagLine || null,
            profile.puuid || null,
            profile.riotRankTier || null,
            profile.riotRankDivision || null,
            profile.riotLp || 0,
            profile.internalMmr || 1200,
            profile.matchesPlayed || 0,
            profile.wins || 0,
            profile.losses || 0,
            profile.registeredLanes || ['FILL'],
            JSON.stringify(profile),
          ]
        );
        console.log(`[Supabase] Jogador ${profile.riotGameName || discordId} salvo com sucesso na nuvem!`);
      } catch (err: any) {
        console.error('[Supabase] Erro ao salvar jogador:', err.message);
      }
    }
  }

  getAllPlayers(): PlayerProfile[] {
    return Array.from(this.players.values());
  }

  async getAllPlayersAsync(): Promise<PlayerProfile[]> {
    if (this.pool && this.isSupabaseConnected) {
      try {
        const res = await this.pool.query('SELECT data, internal_mmr FROM players ORDER BY internal_mmr DESC');
        const list: PlayerProfile[] = [];
        for (const row of res.rows) {
          const p = row.data as PlayerProfile;
          if (p && p.discordId) {
            this.players.set(p.discordId, p);
            list.push(p);
          }
        }
        return list;
      } catch (err: any) {
        console.error('[Supabase] Erro no getAllPlayersAsync:', err.message);
      }
    }
    return this.getAllPlayers();
  }

  // Métodos de Jogador Valorant
  getValPlayer(discordId: string): ValorantPlayerProfile | undefined {
    return this.valPlayers.get(discordId);
  }

  async getValPlayerAsync(discordId: string): Promise<ValorantPlayerProfile | undefined> {
    const cached = this.valPlayers.get(discordId);
    if (cached) return cached;

    if (this.pool && this.isSupabaseConnected) {
      try {
        const res = await this.pool.query("SELECT value FROM server_settings WHERE key = $1", [`val_player_${discordId}`]);
        if (res.rows.length > 0) {
          const p = res.rows[0].value as ValorantPlayerProfile;
          if (p && p.discordId) {
            this.valPlayers.set(discordId, p);
            return p;
          }
        }
      } catch (err: any) {
        console.error('[Supabase] Erro no getValPlayerAsync:', err.message);
      }
    }

    return undefined;
  }

  setValPlayer(discordId: string, profile: ValorantPlayerProfile) {
    this.valPlayers.set(discordId, profile);
    this.saveLocalValPlayers();

    if (this.pool && this.isSupabaseConnected) {
      this.pool.query(
        `INSERT INTO server_settings (key, value, updated_at) 
         VALUES ($1, $2, NOW()) 
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [`val_player_${discordId}`, JSON.stringify(profile)]
      )
      .then(() => console.log(`[Supabase] Jogador Valorant ${profile.riotGameName || discordId} salvo na nuvem!`))
      .catch((err) => console.error('[Supabase] Erro ao salvar jogador Valorant:', err.message));
    }
  }

  async setValPlayerAsync(discordId: string, profile: ValorantPlayerProfile): Promise<void> {
    this.setValPlayer(discordId, profile);
  }

  getAllValPlayers(): ValorantPlayerProfile[] {
    return Array.from(this.valPlayers.values());
  }

  async getAllValPlayersAsync(): Promise<ValorantPlayerProfile[]> {
    if (this.pool && this.isSupabaseConnected) {
      try {
        const res = await this.pool.query("SELECT value FROM server_settings WHERE key LIKE 'val_player_%'");
        for (const row of res.rows) {
          const p = (typeof row.value === 'string' ? JSON.parse(row.value) : row.value) as ValorantPlayerProfile;
          if (p && p.discordId) {
            this.valPlayers.set(p.discordId, p);
          }
        }
      } catch (err: any) {
        console.error('[Supabase] Erro no getAllValPlayersAsync:', err.message);
      }
    }
    return this.getAllValPlayers();
  }

  // Métodos de Partida
  getMatch(matchId: string): MatchData | undefined {
    return this.matches.get(matchId);
  }

  setMatch(matchId: string, match: MatchData) {
    this.matches.set(matchId, match);
    this.saveLocalMatches();

    if (this.pool && this.isSupabaseConnected) {
      this.pool.query(
        `INSERT INTO matches (id, mode, status, room_name, room_password, blue_team, red_team, winner, data, created_at) 
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW()) 
         ON CONFLICT (id) DO UPDATE SET mode = EXCLUDED.mode, status = EXCLUDED.status, room_name = EXCLUDED.room_name, room_password = EXCLUDED.room_password, blue_team = EXCLUDED.blue_team, red_team = EXCLUDED.red_team, winner = EXCLUDED.winner, data = EXCLUDED.data`,
        [
          matchId,
          match.mode || 'RANKED_AUTO',
          match.status,
          match.roomName || `NUKENIN-${matchId.toUpperCase()}`,
          match.roomPassword || 'NKN',
          JSON.stringify(match.blueTeam || []),
          JSON.stringify(match.redTeam || []),
          match.winner || null,
          JSON.stringify(match),
        ]
      ).catch((err) => console.error('[Supabase] Erro ao salvar partida:', err.message));
    }
  }

  // Configurações do Servidor
  getSettings(): ServerSettings {
    return this.settings;
  }

  setWaitingRoom(voiceChannelId: string) {
    this.settings.waitingRoomVoiceId = voiceChannelId;
    this.saveLocalSettings();

    if (this.pool && this.isSupabaseConnected) {
      this.pool.query(
        `INSERT INTO server_settings (key, value, updated_at) 
         VALUES ('settings', $1, NOW()) 
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [JSON.stringify(this.settings)]
      ).catch((err) => console.error('[Supabase] Erro ao salvar settings:', err.message));
    }
  }

  setQueueMessage(channelId: string, messageId: string) {
    this.settings.queueChannelId = channelId;
    this.settings.queueMessageId = messageId;
    this.saveLocalSettings();

    if (this.pool && this.isSupabaseConnected) {
      this.pool.query(
        `INSERT INTO server_settings (key, value, updated_at) 
         VALUES ('settings', $1, NOW()) 
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [JSON.stringify(this.settings)]
      ).catch((err) => console.error('[Supabase] Erro ao salvar settings da fila:', err.message));
    }
  }

  setRankingMessage(channelId: string, messageId: string) {
    this.settings.rankingChannelId = channelId;
    this.settings.rankingMessageId = messageId;
    this.saveLocalSettings();

    if (this.pool && this.isSupabaseConnected) {
      this.pool.query(
        `INSERT INTO server_settings (key, value, updated_at) 
         VALUES ('settings', $1, NOW()) 
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [JSON.stringify(this.settings)]
      ).catch((err) => console.error('[Supabase] Erro ao salvar settings do ranking:', err.message));
    }
  }

  setQueueMode(mode: GameMode) {
    this.settings.queueMode = mode;
    this.saveLocalSettings();

    if (this.pool && this.isSupabaseConnected) {
      this.pool.query(
        `INSERT INTO server_settings (key, value, updated_at) 
         VALUES ('settings', $1, NOW()) 
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [JSON.stringify(this.settings)]
      ).catch((err) => console.error('[Supabase] Erro ao salvar queueMode:', err.message));
    }
  }

  setValQueueMessage(channelId: string, messageId: string) {
    this.settings.valQueueChannelId = channelId;
    this.settings.valQueueMessageId = messageId;
    this.saveLocalSettings();

    if (this.pool && this.isSupabaseConnected) {
      this.pool.query(
        `INSERT INTO server_settings (key, value, updated_at) 
         VALUES ('settings', $1, NOW()) 
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [JSON.stringify(this.settings)]
      ).catch((err) => console.error('[Supabase] Erro ao salvar settings da fila de Valorant:', err.message));
    }
  }

  setValQueueMode(mode: ValGameMode) {
    this.settings.valQueueMode = mode;
    this.saveLocalSettings();

    if (this.pool && this.isSupabaseConnected) {
      this.pool.query(
        `INSERT INTO server_settings (key, value, updated_at) 
         VALUES ('settings', $1, NOW()) 
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [JSON.stringify(this.settings)]
      ).catch((err) => console.error('[Supabase] Erro ao salvar valQueueMode:', err.message));
    }
  }

  setValRankingMessage(channelId: string, messageId: string) {
    this.settings.valRankingChannelId = channelId;
    this.settings.valRankingMessageId = messageId;
    this.saveLocalSettings();

    if (this.pool && this.isSupabaseConnected) {
      this.pool.query(
        `INSERT INTO server_settings (key, value, updated_at) 
         VALUES ('settings', $1, NOW()) 
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [JSON.stringify(this.settings)]
      ).catch((err) => console.error('[Supabase] Erro ao salvar settings do ranking de Valorant:', err.message));
    }
  }

  // Fila Lsson (Servidor dedicado)
  setLssonQueueMessage(channelId: string, messageId: string) {
    this.settings.lssonQueueChannelId = channelId;
    this.settings.lssonQueueMessageId = messageId;
    this.saveLocalSettings();

    if (this.pool && this.isSupabaseConnected) {
      this.pool.query(
        `INSERT INTO server_settings (key, value, updated_at) 
         VALUES ('settings', $1, NOW()) 
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [JSON.stringify(this.settings)]
      ).catch((err) => console.error('[Supabase] Erro ao salvar settings da Fila Lsson:', err.message));
    }
  }

  setLssonRankingMessage(channelId: string, messageId: string) {
    this.settings.lssonRankingChannelId = channelId;
    this.settings.lssonRankingMessageId = messageId;
    this.saveLocalSettings();

    if (this.pool && this.isSupabaseConnected) {
      this.pool.query(
        `INSERT INTO server_settings (key, value, updated_at) 
         VALUES ('settings', $1, NOW()) 
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [JSON.stringify(this.settings)]
      ).catch((err) => console.error('[Supabase] Erro ao salvar settings do ranking Lsson:', err.message));
    }
  }

  async getLssonLeaderboardAsync(): Promise<LssonPlayerProfile[]> {
    if (this.pool && this.isSupabaseConnected) {
      try {
        const res = await this.pool.query("SELECT value FROM server_settings WHERE key = 'lsson_players'");
        if (res.rows.length > 0 && Array.isArray(res.rows[0].value)) {
          this.lssonPlayers.clear();
          for (const p of res.rows[0].value as LssonPlayerProfile[]) {
            if (p && p.discordId) {
              this.lssonPlayers.set(p.discordId, p);
            }
          }
        }
      } catch (err: any) {
        console.error('[Supabase] Erro ao buscar lsson_players:', err.message);
      }
    }

    const list = Array.from(this.lssonPlayers.values());
    list.sort((a, b) => {
      if (b.wins !== a.wins) return b.wins - a.wins;
      const wrA = a.matchesPlayed > 0 ? a.wins / a.matchesPlayed : 0;
      const wrB = b.matchesPlayed > 0 ? b.wins / b.matchesPlayed : 0;
      if (wrB !== wrA) return wrB - wrA;
      return b.matchesPlayed - a.matchesPlayed;
    });
    return list;
  }

  async recordLssonMatchAsync(
    winners: { discordId: string; displayName: string }[],
    losers: { discordId: string; displayName: string }[]
  ): Promise<LssonPlayerProfile[]> {
    // Sincroniza estado atual do banco antes de aplicar delta
    await this.getLssonLeaderboardAsync();

    for (const w of winners) {
      const existing = this.lssonPlayers.get(w.discordId) || {
        discordId: w.discordId,
        displayName: w.displayName,
        wins: 0,
        losses: 0,
        matchesPlayed: 0,
      };
      existing.displayName = w.displayName || existing.displayName;
      existing.wins += 1;
      existing.matchesPlayed += 1;
      this.lssonPlayers.set(w.discordId, existing);
    }

    for (const l of losers) {
      const existing = this.lssonPlayers.get(l.discordId) || {
        discordId: l.discordId,
        displayName: l.displayName,
        wins: 0,
        losses: 0,
        matchesPlayed: 0,
      };
      existing.displayName = l.displayName || existing.displayName;
      existing.losses += 1;
      existing.matchesPlayed += 1;
      this.lssonPlayers.set(l.discordId, existing);
    }

    this.saveLocalLssonPlayers();
    const list = Array.from(this.lssonPlayers.values());

    if (this.pool && this.isSupabaseConnected) {
      try {
        await this.pool.query(
          `INSERT INTO server_settings (key, value, updated_at) 
           VALUES ('lsson_players', $1, NOW()) 
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          [JSON.stringify(list)]
        );
      } catch (err: any) {
        console.error('[Supabase] Erro ao salvar lsson_players:', err.message);
      }
    }

    return this.getLssonLeaderboardAsync();
  }
}

export const db = new DatabaseService();

