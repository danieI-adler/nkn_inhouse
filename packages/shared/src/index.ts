export type GameType = 'LOL' | 'VALORANT';

export type Lane = 'TOP' | 'JUNGLE' | 'MID' | 'ADC' | 'SUPPORT' | 'FILL';

export type ValAgentRole = 'DUELISTA' | 'INICIADOR' | 'CONTROLADOR' | 'SENTINELA' | 'FLEX';

export interface PlayerProfile {
  id: string;
  discordId: string;
  discordTag: string;
  riotGameName: string;
  riotTagLine: string;
  puuid: string;
  riotRankTier: string; // IRON, BRONZE, SILVER, GOLD, PLATINUM, EMERALD, DIAMOND, MASTER, GRANDMASTER, CHALLENGER, UNRANKED
  riotRankDivision: string; // I, II, III, IV
  riotLp: number;
  internalMmr: number;
  mu?: number; // OpenSkill / TrueSkill skill mean
  sigma?: number; // OpenSkill / TrueSkill uncertainty standard deviation
  matchesPlayed: number;
  wins: number;
  losses: number;
  registeredLanes: Lane[];
  topChampions?: { id: string; name: string; level: number; points: number }[];
  laneStats?: Record<string, { wins: number; losses: number }>;
  championStats?: Record<string, { name: string; wins: number; losses: number }>;
}

export interface ValorantPlayerProfile {
  id: string;
  discordId: string;
  discordTag: string;
  riotGameName: string;
  riotTagLine: string;
  puuid: string;
  valRankTier: string; // IRON, BRONZE, SILVER, GOLD, PLATINUM, DIAMOND, ASCENDANT, IMMORTAL, RADIANT, UNRANKED
  valRankDivision: string; // 1, 2, 3
  valRr: number;
  internalMmr: number;
  mu?: number;
  sigma?: number;
  matchesPlayed: number;
  wins: number;
  losses: number;
  preferredRoles: ValAgentRole[];
}

export type GameMode = 'RANKED_AUTO' | 'RANKED_CAPTAIN' | 'CASUAL_ARAM_ZOACAO';
export type ValGameMode = 'VAL_MMR_AUTO' | 'VAL_CAPTAINS';

export type TeamSide = 'BLUE' | 'RED';
export type ValTeamSide = 'ATTACK' | 'DEFENSE';

export interface MatchSlot {
  player: PlayerProfile;
  assignedLane: Lane;
  team: TeamSide;
  isCaptain: boolean;
  championId?: string;
  championName?: string;
}

export interface ValMatchSlot {
  player: ValorantPlayerProfile;
  team: TeamSide;
  isCaptain: boolean;
  chosenSide?: ValTeamSide;
}

export interface MatchData {
  id: string;
  gameType?: GameType;
  mode: GameMode | ValGameMode;
  roomName: string;
  roomPassword: string;
  blueTeam: MatchSlot[];
  redTeam: MatchSlot[];
  discordChannelId?: string;
  discordBlueVoiceId?: string;
  discordRedVoiceId?: string;
  createdAt: number;
  status: 'FORMING' | 'DRAFTING' | 'MAP_VETO' | 'IN_PROGRESS' | 'FINISHED' | 'CANCELLED';
  winner?: TeamSide;
  blueCaptainToken: string;
  redCaptainToken: string;
  spectatorToken: string;
  // Campos exclusivos do Valorant
  valSelectedMap?: string;
  valDeciderSideTeam?: TeamSide;
  valAttackingTeam?: TeamSide;
  valMapVetoState?: ValMapVetoState;
}

export interface ValMapVetoState {
  matchId: string;
  pool: string[]; // ['Ascent', 'Bind', 'Haven', 'Split', 'Lotus', 'Sunset', 'Abyss']
  bannedMaps: { map: string; bannedBy: TeamSide }[];
  pickedMap?: string;
  deciderSidePicker?: TeamSide;
  attackerTeam?: TeamSide;
  currentTurnTeam: TeamSide;
  step: 'BAN_1' | 'BAN_2' | 'BAN_3' | 'BAN_4' | 'BAN_5' | 'BAN_6' | 'SIDE_PICK' | 'FINISHED';
  isCompleted: boolean;
}

export const VALORANT_COMPETITIVE_MAPS = [
  'Ascent',
  'Bind',
  'Haven',
  'Split',
  'Lotus',
  'Sunset',
  'Abyss',
];

export type DraftPhase =
  | 'WAITING'
  | 'READY_CHECK'
  | 'BAN_1'
  | 'PICK_1'
  | 'BAN_2'
  | 'PICK_2'
  | 'SWAP_ROLES'
  | 'FINISHED';

export interface DraftAction {
  type: 'BAN' | 'PICK';
  team: TeamSide;
  stepIndex: number;
  championId?: string;
  championName?: string;
}

export interface DraftState {
  matchId: string;
  phase: DraftPhase;
  currentTurn: TeamSide;
  currentActionType: 'BAN' | 'PICK';
  stepIndex: number;
  timerSecondsRemaining: number;
  blueReady: boolean;
  redReady: boolean;
  blueConnected?: boolean;
  redConnected?: boolean;
  blueHasExtraTime: boolean;
  redHasExtraTime: boolean;
  blueUsedExtraTime: boolean;
  redUsedExtraTime: boolean;
  blueBans: string[];
  redBans: string[];
  blueSlots?: { discordTag: string; riotId: string; riotGameName?: string; lane: Lane }[];
  redSlots?: { discordTag: string; riotId: string; riotGameName?: string; lane: Lane }[];
  bluePicks: { championId: string; championName: string; lane?: Lane; playerPuuid?: string }[];
  redPicks: { championId: string; championName: string; lane?: Lane; playerPuuid?: string }[];
  blueHover?: { championId: string; championName: string } | null;
  redHover?: { championId: string; championName: string } | null;
  isCompleted: boolean;
}

export const DRAFT_SEQUENCE: { type: 'BAN' | 'PICK'; team: TeamSide }[] = [
  // Ban Phase 1 (6 bans: B1, R1, B2, R2, B3, R3)
  { type: 'BAN', team: 'BLUE' },
  { type: 'BAN', team: 'RED' },
  { type: 'BAN', team: 'BLUE' },
  { type: 'BAN', team: 'RED' },
  { type: 'BAN', team: 'BLUE' },
  { type: 'BAN', team: 'RED' },
  // Pick Phase 1 (B1 - R1,R2 - B2,B3 - R3)
  { type: 'PICK', team: 'BLUE' },
  { type: 'PICK', team: 'RED' },
  { type: 'PICK', team: 'RED' },
  { type: 'PICK', team: 'BLUE' },
  { type: 'PICK', team: 'BLUE' },
  { type: 'PICK', team: 'RED' },
  // Ban Phase 2 (R4, B4, R5, B5)
  { type: 'BAN', team: 'RED' },
  { type: 'BAN', team: 'BLUE' },
  { type: 'BAN', team: 'RED' },
  { type: 'BAN', team: 'BLUE' },
  // Pick Phase 2 (R4, B4, B5, R5)
  { type: 'PICK', team: 'RED' },
  { type: 'PICK', team: 'BLUE' },
  { type: 'PICK', team: 'BLUE' },
  { type: 'PICK', team: 'RED' },
];
