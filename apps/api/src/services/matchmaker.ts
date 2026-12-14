import { Lane, PlayerProfile, MatchSlot, ValMatchSlot, ValorantPlayerProfile } from '@nkn/shared';

const LANES: Lane[] = ['TOP', 'JUNGLE', 'MID', 'ADC', 'SUPPORT'];

export interface MatchmakingResult {
  blueTeam: MatchSlot[];
  redTeam: MatchSlot[];
  blueAvgMmr: number;
  redAvgMmr: number;
  mmrDiff: number;
  autofilledPlayers: string[]; // PUUIDs or IDs
}

/**
 * Balanceia 10 jogadores em duas equipes de 5, com rotas Top, Jg, Mid, Adc, Sup
 * e aplicando regra de Autofill nos menores MMRs caso faltem rotas.
 */
export function balanceTeams(players: PlayerProfile[]): MatchmakingResult {
  if (players.length !== 10) {
    throw new Error('Matchmaking requer exatamente 10 jogadores.');
  }

  // Clona e ordena por MMR decrescente
  const sortedPlayers = [...players].sort((a, b) => b.internalMmr - a.internalMmr);

  // Mapeia quem tem preferência para cada rota (FILL conta para todas)
  const playersByLanePreference: Record<Lane, PlayerProfile[]> = {
    TOP: [],
    JUNGLE: [],
    MID: [],
    ADC: [],
    SUPPORT: [],
    FILL: [],
  };

  for (const p of sortedPlayers) {
    if (p.registeredLanes.includes('FILL')) {
      LANES.forEach((l) => playersByLanePreference[l].push(p));
    } else {
      p.registeredLanes.forEach((l) => {
        if (playersByLanePreference[l]) {
          playersByLanePreference[l].push(p);
        }
      });
    }
  }

  // Identifica lanes com carência (< 2 jogadores)
  const autofilledIds: string[] = [];
  const assigned = new Map<string, Lane>();

  // Ordena os jogadores por menor MMR para candidatos a Autofill se necessário
  const lowestMmrFirst = [...sortedPlayers].sort((a, b) => a.internalMmr - b.internalMmr);

  // Algoritmo de atribuição de rota com backtracking simples
  function solveLanes(playerIndex: number, currentAssigned: Map<string, Lane>, laneCounts: Record<Lane, number>): boolean {
    if (playerIndex === sortedPlayers.length) {
      return LANES.every((l) => laneCounts[l] === 2);
    }

    const player = sortedPlayers[playerIndex];
    let eligibleLanes = player.registeredLanes.includes('FILL')
      ? [...LANES]
      : player.registeredLanes.filter((l) => l !== 'FILL');

    // Se as rotas elegíveis estiverem cheias ou vazias, permite qualquer lane disponível (autofill)
    const availableEligible = eligibleLanes.filter((l) => laneCounts[l] < 2);
    const lanesToTry = availableEligible.length > 0
      ? availableEligible
      : LANES.filter((l) => laneCounts[l] < 2);

    if (availableEligible.length === 0 && !player.registeredLanes.includes('FILL')) {
      if (!autofilledIds.includes(player.id)) {
        autofilledIds.push(player.id);
      }
    }

    for (const lane of lanesToTry) {
      currentAssigned.set(player.id, lane);
      laneCounts[lane]++;

      if (solveLanes(playerIndex + 1, currentAssigned, laneCounts)) {
        return true;
      }

      currentAssigned.delete(player.id);
      laneCounts[lane]--;
    }

    return false;
  }

  const laneCounts: Record<Lane, number> = {
    TOP: 0,
    JUNGLE: 0,
    MID: 0,
    ADC: 0,
    SUPPORT: 0,
    FILL: 0,
  };

  const success = solveLanes(0, assigned, laneCounts);
  if (!success) {
    // Fallback garantido: aloca pares pelas rotas
    let idx = 0;
    for (const lane of LANES) {
      assigned.set(sortedPlayers[idx++].id, lane);
      assigned.set(sortedPlayers[idx++].id, lane);
    }
  }

  // Agora que temos 2 jogadores para cada lane, distribuímos entre Azul e Vermelho
  // minimizando a diferença absoluta de MMR entre os dois times
  const lanePairs: Record<Lane, PlayerProfile[]> = {
    TOP: [],
    JUNGLE: [],
    MID: [],
    ADC: [],
    SUPPORT: [],
    FILL: [],
  };

  for (const p of sortedPlayers) {
    const l = assigned.get(p.id)!;
    lanePairs[l].push(p);
  }

  // Existem 2^5 = 32 combinações para os 5 confrontos de rotas. Testamos todas e pegamos a de menor delta.
  let bestBlue: PlayerProfile[] = [];
  let bestRed: PlayerProfile[] = [];
  let minDiff = Infinity;

  const totalCombinations = 1 << 5; // 32
  for (let mask = 0; mask < totalCombinations; mask++) {
    const blue: PlayerProfile[] = [];
    const red: PlayerProfile[] = [];

    LANES.forEach((lane, i) => {
      const pair = lanePairs[lane];
      const p1 = pair[0];
      const p2 = pair[1] || pair[0];

      if ((mask & (1 << i)) === 0) {
        blue.push(p1);
        red.push(p2);
      } else {
        blue.push(p2);
        red.push(p1);
      }
    });

    const blueSum = blue.reduce((acc, p) => acc + (Number(p.internalMmr) || 1200), 0);
    const redSum = red.reduce((acc, p) => acc + (Number(p.internalMmr) || 1200), 0);
    const diff = Math.abs(blueSum - redSum);

    if (diff < minDiff || bestBlue.length === 0) {
      minDiff = diff;
      bestBlue = blue;
      bestRed = red;
    }
  }

  // Fallback de segurança se bestBlue ainda estiver vazio
  if (bestBlue.length === 0 || bestRed.length === 0) {
    bestBlue = LANES.map(l => lanePairs[l][0] || sortedPlayers[0]);
    bestRed = LANES.map(l => lanePairs[l][1] || sortedPlayers[1]);
  }

  // Define capitães como os maiores MMRs de cada lado
  const blueCaptain = [...bestBlue].sort((a, b) => (Number(b.internalMmr) || 1200) - (Number(a.internalMmr) || 1200))[0] || bestBlue[0];
  const redCaptain = [...bestRed].sort((a, b) => (Number(b.internalMmr) || 1200) - (Number(a.internalMmr) || 1200))[0] || bestRed[0];

  const blueSlots: MatchSlot[] = bestBlue.map((p) => ({
    player: p,
    assignedLane: assigned.get(p.id) || 'FILL',
    team: 'BLUE',
    isCaptain: p.id === blueCaptain.id,
  }));

  const redSlots: MatchSlot[] = bestRed.map((p) => ({
    player: p,
    assignedLane: assigned.get(p.id) || 'FILL',
    team: 'RED',
    isCaptain: p.id === redCaptain.id,
  }));

  // Ordena os slots na ordem clássica: TOP, JUNGLE, MID, ADC, SUPPORT
  const laneOrder: Record<Lane, number> = { TOP: 0, JUNGLE: 1, MID: 2, ADC: 3, SUPPORT: 4, FILL: 5 };
  blueSlots.sort((a, b) => laneOrder[a.assignedLane] - laneOrder[b.assignedLane]);
  redSlots.sort((a, b) => laneOrder[a.assignedLane] - laneOrder[b.assignedLane]);

  const blueAvg = Math.round(blueSlots.reduce((s, x) => s + x.player.internalMmr, 0) / 5);
  const redAvg = Math.round(redSlots.reduce((s, x) => s + x.player.internalMmr, 0) / 5);

  return {
    blueTeam: blueSlots,
    redTeam: redSlots,
    blueAvgMmr: blueAvg,
    redAvgMmr: redAvg,
    mmrDiff: Math.abs(blueAvg - redAvg),
    autofilledPlayers: autofilledIds,
  };
}

export interface ValMatchmakingResult {
  blueTeam: ValMatchSlot[];
  redTeam: ValMatchSlot[];
  blueAvgMmr: number;
  redAvgMmr: number;
  mmrDiff: number;
}

/**
 * Balanceamento de Valorant (5v5):
 * Divide os 10 jogadores minimizando a diferença absoluta de MMR (soma ou média),
 * elegendo os 2 maiores MMRs como capitães (um de cada lado).
 */
export function balanceValTeams(players: ValorantPlayerProfile[]): ValMatchmakingResult {
  if (players.length !== 10) {
    throw new Error('Matchmaking de Valorant requer exatamente 10 jogadores.');
  }

  // Ordena por MMR decrescente
  const sorted = [...players].sort((a, b) => (Number(b.internalMmr) || 1200) - (Number(a.internalMmr) || 1200));

  // O maior MMR e o segundo maior MMR são atribuídos a times opostos como capitães
  // Isso garante capitães fortes e competitivos
  const p1 = sorted[0];
  const p2 = sorted[1];
  const rest = sorted.slice(2); // 8 jogadores

  // Precisamos escolher 4 dos 8 jogadores para juntar com p1 no Time Azul,
  // e os outros 4 vão para o Time Vermelho com p2.
  // Combinações: C(8, 4) = 70 combinações. Testamos todas para achar a menor diferença de MMR.
  let bestBluePlayers: ValorantPlayerProfile[] = [];
  let bestRedPlayers: ValorantPlayerProfile[] = [];
  let minDelta = Infinity;

  const totalMasks = 1 << 8; // 256
  for (let mask = 0; mask < totalMasks; mask++) {
    // Conta quantos bits estão ligados (popcount)
    let bits = 0;
    for (let i = 0; i < 8; i++) {
      if ((mask & (1 << i)) !== 0) bits++;
    }
    if (bits !== 4) continue; // queremos exatamente 4 jogadores

    const blueCandidates: ValorantPlayerProfile[] = [p1];
    const redCandidates: ValorantPlayerProfile[] = [p2];

    for (let i = 0; i < 8; i++) {
      if ((mask & (1 << i)) !== 0) {
        blueCandidates.push(rest[i]);
      } else {
        redCandidates.push(rest[i]);
      }
    }

    const blueSum = blueCandidates.reduce((acc, p) => acc + (Number(p.internalMmr) || 1200), 0);
    const redSum = redCandidates.reduce((acc, p) => acc + (Number(p.internalMmr) || 1200), 0);
    const delta = Math.abs(blueSum - redSum);

    if (delta < minDelta) {
      minDelta = delta;
      bestBluePlayers = blueCandidates;
      bestRedPlayers = redCandidates;
    }
  }

  if (bestBluePlayers.length === 0) {
    bestBluePlayers = [p1, rest[0], rest[2], rest[4], rest[6]];
    bestRedPlayers = [p2, rest[1], rest[3], rest[5], rest[7]];
  }

  const blueSlots: ValMatchSlot[] = bestBluePlayers.map((p, idx) => ({
    player: p,
    team: 'BLUE',
    isCaptain: idx === 0, // p1 é o capitão
  }));

  const redSlots: ValMatchSlot[] = bestRedPlayers.map((p, idx) => ({
    player: p,
    team: 'RED',
    isCaptain: idx === 0, // p2 é o capitão
  }));

  const blueAvg = Math.round(blueSlots.reduce((s, x) => s + (x.player.internalMmr || 1200), 0) / 5);
  const redAvg = Math.round(redSlots.reduce((s, x) => s + (x.player.internalMmr || 1200), 0) / 5);

  return {
    blueTeam: blueSlots,
    redTeam: redSlots,
    blueAvgMmr: blueAvg,
    redAvgMmr: redAvg,
    mmrDiff: Math.abs(blueAvg - redAvg),
  };
}
