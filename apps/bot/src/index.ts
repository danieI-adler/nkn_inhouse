import {
  Client,
  GatewayIntentBits,
  Partials,
  ChannelType,
  PermissionFlagsBits,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  EmbedBuilder,
  ChatInputCommandInteraction,
  ButtonInteraction,
  Guild,
  AttachmentBuilder,
} from 'discord.js';
import { io as createSocketClient } from 'socket.io-client';
import * as dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { GameMode, ValGameMode, Lane, VALORANT_COMPETITIVE_MAPS, ValMapVetoState } from '@nkn/shared';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config();

const API_BASE_URL = process.env.API_URL || 'http://localhost:3001';

// Mapeamento de partida para o canal de texto do Discord
const matchTextChannels = new Map<string, string>();

// Estrutura de Fila Geral (Auto MMR e Rotas via /rotas)
export interface QueuedPlayer {
  userId: string;
  tag: string;
  displayName?: string;
  riotName?: string;
  riotTag?: string;
  lanes: string[];
}

const generalQueue: QueuedPlayer[] = [];
let currentQueueMode: GameMode = 'RANKED_AUTO';

// Estrutura de Fila Exclusiva de Valorant
export interface QueuedValPlayer {
  userId: string;
  tag: string;
  displayName?: string;
  riotName?: string;
  riotTag?: string;
  valTier?: string;
  valMmr?: number;
}

const valQueue: QueuedValPlayer[] = [];
let currentValQueueMode: ValGameMode = 'VAL_MMR_AUTO';

let permanentQueueChannelId: string | null = null;
let permanentQueueMessageId: string | null = null;
let permanentRankingChannelId: string | null = null;
let permanentRankingMessageId: string | null = null;

let permanentValQueueChannelId: string | null = null;
let permanentValQueueMessageId: string | null = null;
let permanentValRankingChannelId: string | null = null;
let permanentValRankingMessageId: string | null = null;

// =========================================================================
// FILA LSSON (SERVIDOR DEDICADO: 486715588572479499)
// =========================================================================
const LSSON_GUILD_ID = process.env.LSSON_GUILD_ID || '486715588572479499';

export interface LssonQueuedPlayer {
  userId: string;
  displayName: string;
}

export interface LssonDraftSession {
  id: string;
  guildId: string;
  channelId: string;
  captainA: LssonQueuedPlayer;
  captainB: LssonQueuedPlayer;
  teamA: LssonQueuedPlayer[];
  teamB: LssonQueuedPlayer[];
  remaining: LssonQueuedPlayer[];
  turn: 'A' | 'B';
  status: 'PICKING' | 'READY' | 'FINISHED' | 'CANCELLED';
  winner?: 'A' | 'B';
}

const lssonQueue: LssonQueuedPlayer[] = [];
const lssonDrafts = new Map<string, LssonDraftSession>();
let permanentLssonQueueChannelId: string | null = null;
let permanentLssonQueueMessageId: string | null = null;
let permanentLssonRankingChannelId: string | null = null;
let permanentLssonRankingMessageId: string | null = null;

let cachedBannerAttachmentUrl: string | null = null;
let cachedValBannerAttachmentUrl: string | null = null;
let activeMatchesCount = 0;

// Tratamento global de erros para impedir que exceções do Discord derrubem o processo
process.on('unhandledRejection', (reason: any) => {
  if (reason?.code === 10008 || reason?.message?.includes('Unknown Message')) {
    // Interação/mensagem já foi excluída pelo Discord, ignore silenciosamente
    return;
  }
  console.error('⚠️ [Discord Bot] Unhandled Rejection:', reason);
});

process.on('uncaughtException', (err: any) => {
  if (err?.code === 10008 || err?.message?.includes('Unknown Message')) {
    return;
  }
  console.error('❌ [Discord Bot] Uncaught Exception:', err);
});

export const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
  ],
  partials: [Partials.Channel, Partials.Message],
});

client.once('ready', async () => {
  console.log(`🥷 Nukenin Inhouse Bot online como ${client.user?.tag}`);

  // Auto-deploy dos slash commands no startup
  try {
    const { REST, Routes, SlashCommandBuilder } = await import('discord.js');
    const token = process.env.DISCORD_BOT_TOKEN;
    const clientId = process.env.CLIENT_ID;
    const guildId = process.env.GUILD_ID;
    if (token && clientId && guildId) {
      const cmds = [
        new SlashCommandBuilder().setName('vincular').setDescription('Vincula sua conta da Riot Games ao sistema Inhouse')
          .addStringOption(o => o.setName('riot_id').setDescription('Riot ID no formato Nome#Tag').setRequired(true)),
        new SlashCommandBuilder().setName('rotas').setDescription('Configura suas preferências de rota')
          .addStringOption(o => o.setName('rotas').setDescription('Ex: TOP, MID ou FILL').setRequired(true)),
        new SlashCommandBuilder().setName('painel-fila').setDescription('Envia o painel interativo de matchmaking'),
        new SlashCommandBuilder().setName('resultado').setDescription('Registra o vencedor de uma partida')
          .addStringOption(o => o.setName('partida_id').setDescription('ID da partida (ex: nkn-1234)').setRequired(true))
          .addStringOption(o => o.setName('vencedor').setDescription('Time vencedor').setRequired(true)
            .addChoices({ name: 'Time Azul', value: 'BLUE' }, { name: 'Time Vermelho', value: 'RED' })),
        new SlashCommandBuilder().setName('ranking').setDescription('Exibe a Leaderboard da comunidade Nukenin'),
        new SlashCommandBuilder().setName('setup-ranking').setDescription('Cria o painel permanente do Ranking que se autoatualiza')
          .addChannelOption(o => o.setName('canal').setDescription('Canal onde o ranking será fixado').setRequired(false)),
        new SlashCommandBuilder().setName('set-waiting-room').setDescription('Define o canal de voz geral de espera')
          .addChannelOption(o => o.setName('canal_voz').setDescription('Canal de voz geral').setRequired(true)),
        new SlashCommandBuilder().setName('perfil').setDescription('Exibe o perfil inhouse de um jogador')
          .addUserOption(o => o.setName('usuario').setDescription('Membro do Discord').setRequired(false)),
        new SlashCommandBuilder().setName('setup-fila').setDescription('Cria a mensagem permanente da Fila NKN')
          .addChannelOption(o => o.setName('canal').setDescription('Canal de texto').setRequired(false))
          .addStringOption(o => o.setName('modo').setDescription('Modo de jogo').setRequired(false)
            .addChoices(
              { name: 'Ranked Competitiva (Auto MMR)', value: 'RANKED_AUTO' },
              { name: 'Capitães (Draft com Capitães)', value: 'RANKED_CAPTAIN' },
              { name: 'ARAM / Zoação (Casual)', value: 'CASUAL_ARAM_ZOACAO' })),
        new SlashCommandBuilder().setName('set-modo').setDescription('Altera o modo de jogo da fila')
          .addStringOption(o => o.setName('modo').setDescription('Modo de jogo').setRequired(true)
            .addChoices(
              { name: 'Ranked Competitiva (Auto MMR)', value: 'RANKED_AUTO' },
              { name: 'Capitães (Draft com Capitães)', value: 'RANKED_CAPTAIN' },
              { name: 'ARAM / Zoação (Casual)', value: 'CASUAL_ARAM_ZOACAO' })),
        new SlashCommandBuilder().setName('cancelar-partida').setDescription('Cancela uma partida em andamento')
          .addStringOption(o => o.setName('partida_id').setDescription('ID da partida (ex: nkn-5501)').setRequired(true)),
        new SlashCommandBuilder().setName('test-partida').setDescription('Cria uma partida de teste')
          .addBooleanOption(o => o.setName('mover_voz').setDescription('Mover jogadores para a call? (Padrão: falso)').setRequired(false)),
        // Comandos Exclusivos do Modo Valorant
        new SlashCommandBuilder().setName('vincular-val').setDescription('Vincula seu Riot ID específico para a Inhouse de Valorant')
          .addStringOption(o => o.setName('riot_id').setDescription('Riot ID no formato Nome#Tag (Ex: Aspas#BR1)').setRequired(true))
          .addStringOption(o => o.setName('elo').setDescription('Seu elo no Valorant').setRequired(false)
            .addChoices(
              { name: 'Ferro', value: 'IRON' },
              { name: 'Bronze', value: 'BRONZE' },
              { name: 'Prata', value: 'SILVER' },
              { name: 'Ouro', value: 'GOLD' },
              { name: 'Platina', value: 'PLATINUM' },
              { name: 'Diamante', value: 'DIAMOND' },
              { name: 'Ascendente', value: 'ASCENDANT' },
              { name: 'Imortal', value: 'IMMORTAL' },
              { name: 'Radiante', value: 'RADIANT' },
              { name: 'Unranked', value: 'UNRANKED' }
            ))
          .addIntegerOption(o => o.setName('divisao').setDescription('Divisão de 1 a 3').setRequired(false)
            .addChoices({ name: '1', value: 1 }, { name: '2', value: 2 }, { name: '3', value: 3 })),
        new SlashCommandBuilder().setName('perfil-val').setDescription('Exibe o perfil de Valorant de um jogador')
          .addUserOption(o => o.setName('usuario').setDescription('Membro do Discord').setRequired(false)),
        new SlashCommandBuilder().setName('setup-fila-val').setDescription('Cria a mensagem permanente da Fila de Valorant')
          .addChannelOption(o => o.setName('canal').setDescription('Canal de texto').setRequired(false))
          .addStringOption(o => o.setName('modo').setDescription('Modo de jogo de Valorant').setRequired(false)
            .addChoices(
              { name: 'Balanceamento Automático por MMR', value: 'VAL_MMR_AUTO' },
              { name: 'Modo Capitães (Pick de Jogadores)', value: 'VAL_CAPTAINS' }
            )),
        new SlashCommandBuilder().setName('set-modo-val').setDescription('Altera o modo de jogo da fila de Valorant')
          .addStringOption(o => o.setName('modo').setDescription('Modo de jogo').setRequired(true)
            .addChoices(
              { name: 'Balanceamento Automático por MMR', value: 'VAL_MMR_AUTO' },
              { name: 'Modo Capitães (Pick de Jogadores)', value: 'VAL_CAPTAINS' }
            )),
        new SlashCommandBuilder().setName('setup-ranking-val').setDescription('Cria o painel permanente do Ranking de Valorant')
          .addChannelOption(o => o.setName('canal').setDescription('Canal onde o ranking será fixado').setRequired(false)),
      ].map(cmd => cmd.toJSON());

      const rest = new REST({ version: '10' }).setToken(token);
      await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body: cmds });
      console.log('✅ Slash Commands registrados automaticamente no startup!');

      // Registra os comandos exclusivos da Fila Lsson no servidor dedicado
      if (LSSON_GUILD_ID) {
        try {
          const lssonCmds = [
            new SlashCommandBuilder().setName('setup-fila-lsson').setDescription('Cria o painel permanente da Fila Lsson')
              .addChannelOption(o => o.setName('canal').setDescription('Canal de texto da fila').setRequired(false)),
            new SlashCommandBuilder().setName('setup-ranking-lsson').setDescription('Cria o painel permanente do Ranking da Fila Lsson')
              .addChannelOption(o => o.setName('canal').setDescription('Canal de texto do ranking').setRequired(false)),
            new SlashCommandBuilder().setName('ranking-lsson').setDescription('Exibe o ranking da Fila Lsson'),
            new SlashCommandBuilder().setName('limpar-fila-lsson').setDescription('Limpa todos os jogadores da Fila Lsson atual'),
          ].map(cmd => cmd.toJSON());

          await rest.put(Routes.applicationGuildCommands(clientId, LSSON_GUILD_ID), { body: lssonCmds });
          console.log(`[Fila Lsson] Slash Commands registrados no servidor ${LSSON_GUILD_ID}.`);
        } catch (lssonCmdErr) {
          console.warn(`[Fila Lsson] Não foi possível registrar comandos no servidor ${LSSON_GUILD_ID} (o bot já foi convidado?):`, lssonCmdErr);
        }
      }
    }
  } catch (cmdErr) {
    console.error('⚠️ Falha ao registrar slash commands no startup:', cmdErr);
  }

  // Heartbeat a cada 2 minutos para confirmar que o bot está vivo
  setInterval(() => {
    console.log(`💓 [Heartbeat] Bot vivo | Guilds: ${client.guilds.cache.size} | Ping: ${client.ws.ping}ms | ${new Date().toISOString()}`);
  }, 2 * 60 * 1000);

  // Limpeza automática da fila a cada 1 hora (60 minutos)
  setInterval(async () => {
    if (generalQueue.length > 0) {
      console.log(`🧹 [Reset Horário] Limpando fila com ${generalQueue.length} jogadores inativos.`);
      generalQueue.length = 0;
      if (process.env.GUILD_ID) {
        const guild = await client.guilds.fetch(process.env.GUILD_ID).catch(() => null);
        if (guild) {
          await updatePermanentQueueMessage(guild);
        }
      }
    }
  }, 60 * 60 * 1000);

  // Recupera configurações de fila permanente, ranking permanente e modo salvos
  (async () => {
    try {
      const sRes = await fetch(`${API_BASE_URL}/api/settings`);
      const sData = await sRes.json();
      if (sData.settings) {
        if (sData.settings.queueChannelId) {
          permanentQueueChannelId = sData.settings.queueChannelId;
          permanentQueueMessageId = sData.settings.queueMessageId || null;
          console.log(`📌 Canal de fila permanente carregado: ${permanentQueueChannelId}, Msg: ${permanentQueueMessageId}`);
        }
        if (sData.settings.rankingChannelId) {
          permanentRankingChannelId = sData.settings.rankingChannelId;
          permanentRankingMessageId = sData.settings.rankingMessageId || null;
          console.log(`📌 Canal de ranking permanente carregado: ${permanentRankingChannelId}, Msg: ${permanentRankingMessageId}`);
        }
        if (sData.settings.queueMode) {
          currentQueueMode = sData.settings.queueMode;
          console.log(`🎮 Modo de fila carregado: ${currentQueueMode}`);
        }
        // Valorant
        if (sData.settings.valQueueChannelId) {
          permanentValQueueChannelId = sData.settings.valQueueChannelId;
          permanentValQueueMessageId = sData.settings.valQueueMessageId || null;
          console.log(`📌 Canal de fila permanente de Valorant: ${permanentValQueueChannelId}, Msg: ${permanentValQueueMessageId}`);
        }
        if (sData.settings.valRankingChannelId) {
          permanentValRankingChannelId = sData.settings.valRankingChannelId;
          permanentValRankingMessageId = sData.settings.valRankingMessageId || null;
          console.log(`📌 Canal de ranking permanente de Valorant: ${permanentValRankingChannelId}, Msg: ${permanentValRankingMessageId}`);
        }
        if (sData.settings.valQueueMode) {
          currentValQueueMode = sData.settings.valQueueMode;
          console.log(`🎮 Modo da fila Valorant carregado: ${currentValQueueMode}`);
        }
        // Fila Lsson
        if (sData.settings.lssonQueueChannelId) {
          permanentLssonQueueChannelId = sData.settings.lssonQueueChannelId;
          permanentLssonQueueMessageId = sData.settings.lssonQueueMessageId || null;
          console.log(`[Fila Lsson] Painel de fila carregado: ${permanentLssonQueueChannelId}, Msg: ${permanentLssonQueueMessageId}`);
        }
        if (sData.settings.lssonRankingChannelId) {
          permanentLssonRankingChannelId = sData.settings.lssonRankingChannelId;
          permanentLssonRankingMessageId = sData.settings.lssonRankingMessageId || null;
          console.log(`[Fila Lsson] Painel de ranking carregado: ${permanentLssonRankingChannelId}, Msg: ${permanentLssonRankingMessageId}`);
        }
      }

      // Atualiza os painéis permanentes da fila e do ranking no Discord
      if (process.env.GUILD_ID) {
        const guild = await client.guilds.fetch(process.env.GUILD_ID).catch(() => null);
        if (guild) {
          await updatePermanentQueueMessage(guild);
          await updatePermanentRankingMessage(guild);
          await updatePermanentValQueueMessage(guild);
          await updatePermanentValRankingMessage(guild);
        }
      }
      if (LSSON_GUILD_ID) {
        const lssonGuild = await client.guilds.fetch(LSSON_GUILD_ID).catch(() => null);
        if (lssonGuild) {
          await updatePermanentLssonQueueMessage(lssonGuild);
          await updatePermanentLssonRankingMessage(lssonGuild);
        }
      }
    } catch (e) {
      console.warn('Não foi possível carregar configurações permanentes na inicialização:', e);
    }
  })();

  // Conecta ao Socket.io da API para escutar término do draft
  try {
    const socket = createSocketClient(API_BASE_URL);
    socket.on('connect', () => {
      console.log('📡 Bot conectado ao WebSocket da API Nukenin!');
    });

    socket.on('draft_completed_broadcast', async ({ matchId }: { matchId: string }) => {
      console.log(`📸 Draft finalizado para a partida #${matchId}! Gerando e enviando print do draft...`);
      const channelId = matchTextChannels.get(matchId);
      if (!channelId) return;

      try {
        const channel = await client.channels.fetch(channelId);
        if (channel && channel.isTextBased() && 'send' in channel) {
          // Aguarda 1 segundo para garantir que o estado final do draft foi consolidado
          setTimeout(async () => {
            try {
              const cardRes = await fetch(`${API_BASE_URL}/api/matches/${matchId}/card`);
              if (cardRes.ok) {
                const arrayBuf = await cardRes.arrayBuffer();
                const buffer = Buffer.from(arrayBuf);
                const attachment = new AttachmentBuilder(buffer, { name: `draft-final-${matchId}.png` });

                const embed = new EmbedBuilder()
                  .setTitle(`✅ DRAFT FINALIZADO - #${matchId.toUpperCase()}`)
                  .setDescription(
                    `O draft da partida terminou! As escolhas e bans foram definidos.\n` +
                    `🎮 Entrem na sala personalizada do LoL e iniciem a partida!`
                  )
                  .setColor('#10b981')
                  .setImage(`attachment://draft-final-${matchId}.png`)
                  .setFooter({ text: 'Inhouse Nukenin • Use /resultado ao finalizar o jogo' });

                await (channel as any).send({ embeds: [embed], files: [attachment] });

                // Busca dados atualizados da partida e posta o painel interativo de seleção de campeão e rota
                const matchRes = await fetch(`${API_BASE_URL}/api/matches/${matchId}`);
                if (matchRes.ok) {
                  const matchData = await matchRes.json();
                  const match = matchData.match;
                  await sendLobbySelectionPanel(channel, match);
                }
              }
            } catch (cardErr) {
              console.error('Erro ao enviar card final do draft:', cardErr);
            }
          }, 1200);
        }
      } catch (err) {
        console.error('Erro ao processar envio do print do draft:', err);
      }
    });
  } catch (socketErr) {
    console.error('Erro ao inicializar conexão socket do bot:', socketErr);
  }
});

// Comandos e Interações de Fila
client.on('interactionCreate', async (interaction) => {
  try {
  console.log(`[Discord Bot] Interação recebida: tipo=${interaction.type}, usuario=${interaction.user.tag}`);
  if (interaction.isButton()) {
    console.log(`[Discord Bot] Botão clicado: ${interaction.customId}`);
    handleButtonQueue(interaction);
    return;
  }

  if (interaction.isStringSelectMenu()) {
    console.log(`[Discord Bot] Menu de seleção: ${interaction.customId}`);
    await handleSelectMenuInteraction(interaction);
    return;
  }

  if (!interaction.isChatInputCommand()) return;

  const { commandName } = interaction;
  console.log(`[Discord Bot] Comando de barra executado: /${commandName}`);

  if (commandName === 'vincular') {
    const riotId = interaction.options.getString('riot_id', true);
    const [gameName, tagLine] = riotId.split('#');

    if (!gameName || !tagLine) {
      await interaction.reply({
        content: '❌ Formato inválido! Envie no formato `Nome#Tag` (Ex: `Faker#BR1`).',
        ephemeral: true,
      });
      return;
    }

    await interaction.deferReply({ ephemeral: true });

    try {
      const res = await fetch(`${API_BASE_URL}/api/players/link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          discordId: interaction.user.id,
          discordTag: interaction.user.tag,
          gameName,
          tagLine,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        await interaction.editReply(`❌ Erro ao vincular: ${data.message || 'Conta não encontrada.'}`);
        return;
      }

      await interaction.editReply(
        `✅ Conta **${data.profile.riotGameName}#${data.profile.riotTagLine}** vinculada com sucesso!\n` +
        `🏆 Elo SoloQ: **${data.profile.riotRankTier} ${data.profile.riotRankDivision}** (${data.profile.riotLp} LP)\n` +
        `⚡ MMR Inicial: **${data.profile.internalMmr}**`
      );
    } catch (err: any) {
      await interaction.editReply(`❌ Falha de comunicação com o backend: ${err.message}`);
    }
  }

  if (commandName === 'rotas') {
    const rawLanes = interaction.options.getString('rotas', true).toUpperCase();
    const lanes = rawLanes.split(',').map((l) => l.trim()) as Lane[];

    if (lanes.includes('FILL') && lanes.length > 1) {
      await interaction.reply({ content: '⚠️ Ao selecionar "FILL", selecione apenas ele.', ephemeral: true });
      return;
    }

    if (!lanes.includes('FILL') && (lanes.length < 2 || lanes.length > 4)) {
      await interaction.reply({
        content: '⚠️ Você deve escolher entre 2 e 4 rotas (ex: `TOP, MID`) ou apenas `FILL`.',
        ephemeral: true,
      });
      return;
    }

    await interaction.deferReply({ ephemeral: true });

    try {
      const res = await fetch(`${API_BASE_URL}/api/players/lanes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ discordId: interaction.user.id, lanes }),
      });

      const data = await res.json();
      if (!res.ok) {
        await interaction.editReply(`❌ Erro ao salvar rotas: ${data.message}`);
        return;
      }

      // Atualiza cargos no servidor
      await syncLaneRoles(interaction.guild!, interaction.user.id, lanes);

      await interaction.editReply(`✅ Rotas atualizadas com sucesso: **${lanes.join(', ')}**`);
    } catch (err: any) {
      await interaction.editReply(`❌ Falha ao salvar rotas: ${err.message}`);
    }
  }

  if (commandName === 'setup-fila') {
    await interaction.deferReply({ ephemeral: true });

    const targetChannel = (interaction.options.getChannel('canal') as any) || interaction.channel;
    if (!targetChannel || !targetChannel.isTextBased() || !('send' in targetChannel)) {
      await interaction.editReply('⚠️ Canal inválido para postar a fila.');
      return;
    }

    const selectedModo = interaction.options.getString('modo') as GameMode | null;
    if (selectedModo) {
      currentQueueMode = selectedModo;
      await fetch(`${API_BASE_URL}/api/settings/queue-mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: selectedModo }),
      }).catch((e) => console.warn('Falha ao sincronizar queue-mode:', e));
    }

    try {
      const payload = await buildQueueEmbedAndButtons();
      const message = await targetChannel.send(payload);
      permanentQueueChannelId = targetChannel.id;
      permanentQueueMessageId = message.id;

      if (message.attachments.size > 0) {
        cachedBannerAttachmentUrl = message.attachments.first()?.url || null;
      }

      // Salva no banco de dados Supabase para persistência contínua
      await fetch(`${API_BASE_URL}/api/settings/queue-message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelId: targetChannel.id, messageId: message.id }),
      });

      await interaction.editReply(`✅ Painel oficial permanente da Fila NKN fixado com sucesso em <#${targetChannel.id}>! Modo: **${currentQueueMode}**`);
    } catch (e: any) {
      await interaction.editReply(`❌ Erro ao configurar painel de fila: ${e.message}`);
    }
  }

  if (commandName === 'set-modo') {
    await interaction.deferReply({ ephemeral: true });
    const selectedModo = interaction.options.getString('modo', true) as GameMode;
    currentQueueMode = selectedModo;

    try {
      await fetch(`${API_BASE_URL}/api/settings/queue-mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: selectedModo }),
      });

      if (interaction.guild) {
        await updatePermanentQueueMessage(interaction.guild);
      }

      const modeLabels: Record<GameMode, string> = {
        RANKED_AUTO: 'Ranked Competitiva (Auto MMR)',
        RANKED_CAPTAIN: 'Capitães (Draft com Capitães)',
        CASUAL_ARAM_ZOACAO: 'ARAM / Zoação (Casual)',
      };

      await interaction.editReply(`🎮 Modo da fila alterado para: **${modeLabels[selectedModo] || selectedModo}**! O painel permanente foi atualizado.`);
    } catch (e: any) {
      await interaction.editReply(`❌ Erro ao alterar modo da fila: ${e.message}`);
    }
  }

  if (commandName === 'painel-fila') {
    await interaction.deferReply({ ephemeral: true });
    try {
      const payload = await buildQueueEmbedAndButtons();
      const message = await (interaction.channel as any).send(payload);
      permanentQueueChannelId = interaction.channelId;
      permanentQueueMessageId = message.id;

      if (message.attachments.size > 0) {
        cachedBannerAttachmentUrl = message.attachments.first()?.url || null;
      }

      await fetch(`${API_BASE_URL}/api/settings/queue-message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelId: interaction.channelId, messageId: message.id }),
      });

      await interaction.editReply('✅ Painel oficial da fila enviado e configurado!');
    } catch (e: any) {
      await interaction.editReply(`❌ Erro: ${e.message}`);
    }
  }

  if (commandName === 'set-waiting-room') {
    const channel = interaction.options.getChannel('canal_voz', true);
    if (channel.type !== ChannelType.GuildVoice) {
      await interaction.reply({ content: '⚠️ Por favor, selecione um canal de voz válido.', ephemeral: true });
      return;
    }

    try {
      await fetch(`${API_BASE_URL}/api/settings/waiting-room`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ waitingRoomVoiceId: channel.id }),
      });

      await interaction.reply({ content: `✅ Sala de espera definida para: **${channel.name}**!`, ephemeral: true });
    } catch (e: any) {
      await interaction.reply({ content: `❌ Erro ao salvar: ${e.message}`, ephemeral: true });
    }
  }

  if (commandName === 'ranking') {
    await interaction.deferReply();

    try {
      const payload = await buildRankingEmbedAndButtons();
      await interaction.editReply(payload);
    } catch (err: any) {
      await interaction.editReply(`❌ Erro ao consultar ranking: ${err.message}`);
    }
  }

  if (commandName === 'setup-ranking') {
    await interaction.deferReply({ ephemeral: true });

    const targetChannel = (interaction.options.getChannel('canal') as any) || interaction.channel;
    if (!targetChannel || !targetChannel.isTextBased() || !('send' in targetChannel)) {
      await interaction.editReply('⚠️ Canal inválido para postar o ranking.');
      return;
    }

    try {
      const payload = await buildRankingEmbedAndButtons();
      const message = await targetChannel.send(payload);
      permanentRankingChannelId = targetChannel.id;
      permanentRankingMessageId = message.id;

      // Salva no banco de dados para persistência contínua
      await fetch(`${API_BASE_URL}/api/settings/ranking-message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelId: targetChannel.id, messageId: message.id }),
      });

      await interaction.editReply(`✅ Painel oficial permanente do Ranking fixado com sucesso em <#${targetChannel.id}>!`);
    } catch (e: any) {
      await interaction.editReply(`❌ Erro ao configurar painel de ranking: ${e.message}`);
    }
  }

  if (commandName === 'perfil') {
    console.log('[Discord Bot] /perfil invoked for user', interaction.user.id);
    const targetUser = interaction.options.getUser('usuario') || interaction.user;
    await interaction.deferReply();

    try {
      const res = await fetch(`${API_BASE_URL}/api/players/${targetUser.id}`);
      const data = await res.json();

      if (!res.ok || !data.success || !data.profile) {
        await interaction.editReply(`❌ O usuário <@${targetUser.id}> ainda não vinculou sua conta Riot (use \`/vincular\`).`);
        return;
      }

      const p = data.profile;
      const totalGames = p.matchesPlayed || 0;
      const winrate = totalGames > 0 ? Math.round((p.wins / totalGames) * 100) : 0;
      const opggUrl = `https://www.op.gg/summoners/br/${encodeURIComponent(p.riotGameName)}-${encodeURIComponent(p.riotTagLine)}`;

      let champsText = 'Sem dados de maestria disponíveis.';
      if (p.topChampions && p.topChampions.length > 0) {
        champsText = p.topChampions
          .map(
            (c: any, i: number) =>
              `${i + 1}. **${c.name}** • Maestria Lv ${c.level} • \`${c.points.toLocaleString('pt-BR')} pts\``
          )
          .join('\n');
      }

      // Estatísticas por Rota na Inhouse
      let laneStatsText = '*(Ainda sem dados registrados)*';
      if (p.laneStats && Object.keys(p.laneStats).length > 0) {
        laneStatsText = Object.entries(p.laneStats)
          .map(([lane, s]: [string, any]) => {
            const tot = s.wins + s.losses;
            const wr = tot > 0 ? Math.round((s.wins / tot) * 100) : 0;
            return `\`${lane}\`: **${s.wins}V** ${s.losses}D (${wr}% WR)`;
          })
          .join('\n');
      }

      // Estatísticas por Campeão na Inhouse
      let champStatsText = '*(Ainda sem dados registrados)*';
      if (p.championStats && Object.keys(p.championStats).length > 0) {
        champStatsText = Object.values(p.championStats)
          .sort((a: any, b: any) => (b.wins + b.losses) - (a.wins + a.losses))
          .slice(0, 5)
          .map((s: any) => {
            const tot = s.wins + s.losses;
            const wr = tot > 0 ? Math.round((s.wins / tot) * 100) : 0;
            return `**${s.name}**: **${s.wins}V** ${s.losses}D (${wr}% WR)`;
          })
          .join('\n');
      }

      const embed = new EmbedBuilder()
        .setTitle(`🥷 Perfil Inhouse • ${p.riotGameName}#${p.riotTagLine}`)
        .setDescription(`Informações de invocador e desempenho competitivo de <@${targetUser.id}>`)
        .setThumbnail(targetUser.displayAvatarURL())
        .setColor('#7c3aed')
        .addFields(
          {
            name: '🏆 Elo SoloQ (LoL)',
            value: `**${p.riotRankTier} ${p.riotRankDivision}** (${p.riotLp} LP)`,
            inline: true,
          },
          {
            name: '⚡ MMR Inhouse',
            value: `**${p.internalMmr}**`,
            inline: true,
          },
          {
            name: '🎯 Rotas Principais',
            value: `\`${p.registeredLanes?.join(', ') || 'FILL'}\``,
            inline: true,
          },
          {
            name: '📊 Geral Inhouse',
            value: `**${totalGames}** jogos • **${p.wins}**V / **${p.losses}**D (${winrate}% WR)`,
            inline: true,
          },
          {
            name: '🗺️ WR por Rota (Inhouse)',
            value: laneStatsText,
            inline: true,
          },
          {
            name: '⚔️ WR por Campeão (Inhouse)',
            value: champStatsText,
            inline: true,
          },
          {
            name: '⭐ Maestria Riot (SoloQ)',
            value: champsText,
            inline: false,
          }
        )
        .setFooter({ text: 'Nukenin League • Dados integrados via Riot Games API' })
        .setTimestamp();

      await interaction.editReply({ embeds: [embed] });
    } catch (err: any) {
      await interaction.editReply(`❌ Falha ao buscar perfil: ${err.message}`);
    }
  }

  if (commandName === 'resultado') {
    const matchId = interaction.options.getString('partida_id', true);
    const winner = interaction.options.getString('vencedor', true).toUpperCase() as 'BLUE' | 'RED';

    await interaction.deferReply();

    try {
      const res = await fetch(`${API_BASE_URL}/api/matches/report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ matchId, winner }),
      });

      const data = await res.json();
      if (!res.ok) {
        await interaction.editReply(`❌ Erro ao registrar resultado: ${data.message}`);
        return;
      }

      let summaryText = '';
      if (Array.isArray(data.results) && data.results.length > 0) {
        const winners = data.results.filter((r: any) => r.won);
        const losers = data.results.filter((r: any) => !r.won);

        summaryText = '\n\n**Vitória:**\n' +
          winners.map((w: any) => `<@${w.discordId}> (**+${w.delta}**) → \`${w.newMmr}\``).join('\n') +
          '\n\n**Derrota:**\n' +
          losers.map((l: any) => `<@${l.discordId}> (**${l.delta}**) → \`${l.newMmr}\``).join('\n');
      }

      await interaction.editReply(
        `🏆 **Partida #${matchId} Concluída!**\n` +
        `Vencedor: **Time ${winner === 'BLUE' ? 'Azul' : 'Vermelho'}**.\n` +
        summaryText +
        `\n\n🔄 Movendo jogadores de volta para a sala de espera e agendando limpeza dos canais...`
      );

      // Auto-move dos jogadores de volta para a waiting room e limpeza de canais
      if (activeMatchesCount > 0) activeMatchesCount--;
      if (interaction.guild) {
        await updatePermanentQueueMessage(interaction.guild);
        await updatePermanentRankingMessage(interaction.guild);
      }
      await cleanupMatchChannelsAndReturnPlayers(interaction.guild!, matchId);
    } catch (err: any) {
      await interaction.editReply(`❌ Falha: ${err.message}`);
    }
  }

  if (commandName === 'cancelar-partida') {
    const matchId = interaction.options.getString('partida_id', true);
    console.log('[Discord Bot] /cancelar-partida invoked, matchId=', matchId);
    await interaction.deferReply({ ephemeral: true });

    try {
      if (activeMatchesCount > 0) activeMatchesCount--;
      if (interaction.guild) {
        await updatePermanentQueueMessage(interaction.guild);
        await cleanupMatchChannelsAndReturnPlayers(interaction.guild, matchId, true);
      }
      console.log('[Discord Bot] /cancelar-partida cleanup completed for', matchId);
      await interaction.editReply(`🛑 Partida **#${matchId.toUpperCase()}** cancelada com sucesso! As salas foram excluídas imediatamente.`).catch(() => null);
    } catch (err: any) {
      console.error('[Discord Bot] Error in /cancelar-partida:', err);
      await interaction.editReply(`❌ Erro ao cancelar partida: ${err.message}`).catch(() => null);
    }
  }

  if (commandName === 'test-partida') {
    await interaction.deferReply({ ephemeral: true });

    try {
      // Busca os jogadores vinculados do banco para simular a partida
      const lRes = await fetch(`${API_BASE_URL}/api/leaderboard`);
      const lData = await lRes.json();
      const players = lData.leaderboard || [];

      if (players.length < 1) {
        await interaction.editReply('❌ Nenhum jogador vinculado encontrado no banco para teste.');
        return;
      }

      // Preenche os 10 slots com os jogadores disponíveis (garantindo que o chamador faça parte)
      const callerId = interaction.user.id;
      const testPlayerIds: string[] = [callerId];

      for (const p of players) {
        if (testPlayerIds.length >= 10) break;
        if (!testPlayerIds.includes(p.discordId)) {
          testPlayerIds.push(p.discordId);
        }
      }

      // Se ainda faltar jogadores para 10, preenche com duplicatas controladas para a API aceitar
      let mockIdx = 1;
      while (testPlayerIds.length < 10) {
        const fallbackId = players[mockIdx % players.length]?.discordId || callerId;
        testPlayerIds.push(fallbackId);
        mockIdx++;
      }

      if (interaction.guild) {
        const moveVoice = interaction.options.getBoolean('mover_voz') ?? false;
        await createMatchRoom(interaction.guild, testPlayerIds, currentQueueMode, moveVoice);
        await interaction.editReply(`🎮 **Partida de Teste Criada!** Confira a nova categoria e canais criados no servidor.${moveVoice ? ' (Jogadores movidos para call)' : ' (Voz mantida inalterada)'}`);
      }
    } catch (err: any) {
      await interaction.editReply(`❌ Erro ao disparar partida de teste: ${err.message}`);
    }
  }

  // ==========================================
  // HANDLERS DOS COMANDOS DE VALORANT
  // ==========================================

  if (commandName === 'vincular-val') {
    const riotId = interaction.options.getString('riot_id', true);
    const [gameName, tagLine] = riotId.split('#');

    if (!gameName || !tagLine) {
      await interaction.reply({
        content: '❌ Formato inválido! Envie no formato `Nome#Tag` (Ex: `Aspas#BR1`).',
        ephemeral: true,
      });
      return;
    }

    const rankTier = interaction.options.getString('elo') || 'UNRANKED';
    const rankDivision = interaction.options.getInteger('divisao') || 1;

    await interaction.deferReply({ ephemeral: true });

    try {
      const res = await fetch(`${API_BASE_URL}/api/val/players/link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          discordId: interaction.user.id,
          discordTag: interaction.user.tag,
          gameName,
          tagLine,
          rankTier,
          rankDivision,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        await interaction.editReply(`❌ Erro ao vincular conta de Valorant: ${data.message || 'Conta não encontrada.'}`);
        return;
      }

      await interaction.editReply(
        `🎯 **Conta de Valorant Vinculada com Sucesso!**\n` +
        `👤 **Riot ID:** \`${data.profile.riotGameName}#${data.profile.riotTagLine}\`\n` +
        `🏅 **Elo Declarado:** \`${data.profile.valRankTier} ${data.profile.valRankDivision}\`\n` +
        `⚡ **MMR Inicial:** \`${data.profile.internalMmr}\` (Cadastro independente do LoL)`
      );
    } catch (err: any) {
      await interaction.editReply(`❌ Falha de comunicação com o backend: ${err.message}`);
    }
  }

  if (commandName === 'perfil-val') {
    const targetUser = interaction.options.getUser('usuario') || interaction.user;
    await interaction.deferReply();

    try {
      const res = await fetch(`${API_BASE_URL}/api/val/players/${targetUser.id}`);
      const data = await res.json();

      if (!res.ok || !data.success || !data.profile) {
        await interaction.editReply(`❌ O usuário <@${targetUser.id}> ainda não vinculou seu perfil de Valorant (use \`/vincular-val\`).`);
        return;
      }

      const p = data.profile;
      const totalGames = p.matchesPlayed || 0;
      const winrate = totalGames > 0 ? Math.round((p.wins / totalGames) * 100) : 0;
      const trackerUrl = `https://tracker.gg/valorant/profile/riot/${encodeURIComponent(p.riotGameName)}%23${encodeURIComponent(p.riotTagLine)}/overview`;

      const embed = new EmbedBuilder()
        .setTitle(`🎯 Perfil Inhouse Valorant • ${p.riotGameName}#${p.riotTagLine}`)
        .setDescription(`Informações de agente e estatísticas competitivas de <@${targetUser.id}>`)
        .setThumbnail(targetUser.displayAvatarURL())
        .setColor('#ef4444')
        .addFields(
          {
            name: '🏆 Elo Declarado',
            value: `**${p.valRankTier} ${p.valRankDivision}**`,
            inline: true,
          },
          {
            name: '⚡ MMR Inhouse',
            value: `**${p.internalMmr}**`,
            inline: true,
          },
          {
            name: '📊 Partidas na Inhouse',
            value: `**${totalGames}** jogos • **${p.wins}**V / **${p.losses}**D (${winrate}% WR)`,
            inline: true,
          },
          {
            name: '🔗 Tracker GG',
            value: `[Ver Perfil no Tracker](${trackerUrl})`,
            inline: false,
          }
        )
        .setFooter({ text: 'Inhouse Nukenin • Modo Valorant' });

      await interaction.editReply({ embeds: [embed] });
    } catch (err: any) {
      await interaction.editReply(`❌ Erro ao buscar perfil de Valorant: ${err.message}`);
    }
  }

  if (commandName === 'setup-fila-val') {
    await interaction.deferReply({ ephemeral: true });

    const targetChannel = (interaction.options.getChannel('canal') as any) || interaction.channel;
    if (!targetChannel || !targetChannel.isTextBased() || !('send' in targetChannel)) {
      await interaction.editReply('⚠️ Canal inválido para postar a fila de Valorant.');
      return;
    }

    const selectedModo = interaction.options.getString('modo') as ValGameMode | null;
    if (selectedModo) {
      currentValQueueMode = selectedModo;
      await fetch(`${API_BASE_URL}/api/val/settings/queue-mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: selectedModo }),
      }).catch((e) => console.warn('Falha ao sincronizar queue-mode val:', e));
    }

    try {
      const payload = await buildValQueueEmbedAndButtons();
      const message = await targetChannel.send(payload);
      permanentValQueueChannelId = targetChannel.id;
      permanentValQueueMessageId = message.id;

      if (message.attachments.size > 0) {
        cachedValBannerAttachmentUrl = message.attachments.first()?.url || null;
      }

      await fetch(`${API_BASE_URL}/api/val/settings/queue-message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelId: targetChannel.id, messageId: message.id }),
      });

      await interaction.editReply(`✅ Painel oficial permanente da Fila de **Valorant** fixado em <#${targetChannel.id}>! Modo: **${currentValQueueMode}**`);
    } catch (e: any) {
      await interaction.editReply(`❌ Erro ao configurar painel de fila de Valorant: ${e.message}`);
    }
  }

  if (commandName === 'set-modo-val') {
    await interaction.deferReply({ ephemeral: true });
    const selectedModo = interaction.options.getString('modo', true) as ValGameMode;
    currentValQueueMode = selectedModo;

    try {
      await fetch(`${API_BASE_URL}/api/val/settings/queue-mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: selectedModo }),
      });

      if (interaction.guild) {
        await updatePermanentValQueueMessage(interaction.guild);
      }

      const modeLabels: Record<ValGameMode, string> = {
        VAL_MMR_AUTO: 'Balanceamento Automático por MMR',
        VAL_CAPTAINS: 'Modo Capitães (Pick de Jogadores)',
      };

      await interaction.editReply(`🎯 Modo da fila de Valorant alterado para: **${modeLabels[selectedModo] || selectedModo}**! O painel permanente foi atualizado.`);
    } catch (e: any) {
      await interaction.editReply(`❌ Erro ao alterar modo da fila de Valorant: ${e.message}`);
    }
  }

  if (commandName === 'setup-ranking-val') {
    await interaction.deferReply({ ephemeral: true });

    const targetChannel = (interaction.options.getChannel('canal') as any) || interaction.channel;
    if (!targetChannel || !targetChannel.isTextBased() || !('send' in targetChannel)) {
      await interaction.editReply('⚠️ Canal inválido para postar o ranking de Valorant.');
      return;
    }

    try {
      const payload = await buildValRankingEmbedAndButtons();
      const message = await targetChannel.send(payload);
      permanentValRankingChannelId = targetChannel.id;
      permanentValRankingMessageId = message.id;

      await fetch(`${API_BASE_URL}/api/val/settings/ranking-message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelId: targetChannel.id, messageId: message.id }),
      });

      await interaction.editReply(`✅ Painel oficial permanente do Ranking de **Valorant** fixado em <#${targetChannel.id}>!`);
    } catch (e: any) {
      await interaction.editReply(`❌ Erro ao configurar painel de ranking de Valorant: ${e.message}`);
    }
  }

  // =========================================================================
  // COMANDOS EXCLUSIVOS DA FILA LSSON
  // =========================================================================
  if (commandName === 'setup-fila-lsson') {
    await interaction.deferReply({ ephemeral: true });
    const targetChannel = (interaction.options.getChannel('canal') as any) || interaction.channel;
    if (!targetChannel || !targetChannel.isTextBased() || !('send' in targetChannel)) {
      await interaction.editReply('Canal inválido para fixar a Fila Lsson.');
      return;
    }

    try {
      const payload = buildLssonQueueEmbedAndButtons();
      const message = await targetChannel.send(payload);
      permanentLssonQueueChannelId = targetChannel.id;
      permanentLssonQueueMessageId = message.id;

      await fetch(`${API_BASE_URL}/api/lsson/settings/queue-message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelId: targetChannel.id, messageId: message.id }),
      });

      await interaction.editReply(`Painel da **Fila Lsson** fixado em <#${targetChannel.id}>.`);
    } catch (e: any) {
      await interaction.editReply(`Erro ao configurar Fila Lsson: ${e.message}`);
    }
  }

  if (commandName === 'setup-ranking-lsson') {
    await interaction.deferReply({ ephemeral: true });
    const targetChannel = (interaction.options.getChannel('canal') as any) || interaction.channel;
    if (!targetChannel || !targetChannel.isTextBased() || !('send' in targetChannel)) {
      await interaction.editReply('Canal inválido para fixar o Ranking Lsson.');
      return;
    }

    try {
      const payload = await buildLssonRankingEmbedAndButtons();
      const message = await targetChannel.send(payload);
      permanentLssonRankingChannelId = targetChannel.id;
      permanentLssonRankingMessageId = message.id;

      await fetch(`${API_BASE_URL}/api/lsson/settings/ranking-message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelId: targetChannel.id, messageId: message.id }),
      });

      await interaction.editReply(`Painel permanente do **Ranking Lsson** fixado em <#${targetChannel.id}>.`);
    } catch (e: any) {
      await interaction.editReply(`Erro ao configurar Ranking Lsson: ${e.message}`);
    }
  }

  if (commandName === 'ranking-lsson') {
    await interaction.deferReply();
    try {
      const payload = await buildLssonRankingEmbedAndButtons();
      await interaction.editReply(payload);
    } catch (e: any) {
      await interaction.editReply(`Erro ao consultar Ranking Lsson: ${e.message}`);
    }
  }

  if (commandName === 'limpar-fila-lsson') {
    await interaction.deferReply({ ephemeral: true });
    lssonQueue.length = 0;
    if (interaction.guild) {
      await updatePermanentLssonQueueMessage(interaction.guild);
    }
    await interaction.editReply('Fila Lsson limpa com sucesso.');
  }
  } catch (outerErr: any) {
    console.error('[Discord Bot] ❌ Erro FATAL no interactionCreate handler:', outerErr);
    try {
      if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
        await interaction.reply({ content: '❌ Ocorreu um erro inesperado ao processar este comando.', ephemeral: true });
      } else if (interaction.isRepliable() && interaction.deferred) {
        await interaction.editReply('❌ Ocorreu um erro inesperado ao processar este comando.').catch(() => null);
      }
    } catch (_) { /* ignore */ }
  }
});

// Captura erros do client do Discord
client.on('error', (err) => {
  console.error('[Discord Bot] ❌ Client error:', err);
});
async function handleButtonQueue(interaction: ButtonInteraction) {
  const userId = interaction.user.id;
  const customId = interaction.customId;

  // =========================================================================
  // BOTÕES EXCLUSIVOS DA FILA LSSON
  // =========================================================================
  if (customId.startsWith('lsson_')) {
    await handleLssonButton(interaction);
    return;
  }

  // 0. Botão Atualizar Ranking
  if (customId === 'ranking_refresh') {
    await interaction.deferReply({ ephemeral: true });
    try {
      if (interaction.guild) {
        await updatePermanentRankingMessage(interaction.guild);
      }
      await interaction.editReply({ content: '🔄 Ranking atualizado com sucesso!' });
    } catch (err: any) {
      await interaction.editReply({ content: `❌ Erro ao atualizar ranking: ${err.message}` });
    }
    return;
  }

  // 1. Botão Sair da Fila
  if (customId === 'queue_leave') {
    await interaction.deferReply({ ephemeral: true });
    const idx = generalQueue.findIndex((p) => p.userId === userId);
    if (idx !== -1) {
      generalQueue.splice(idx, 1);
      await interaction.editReply({ content: '🚪 Você saiu da fila.' });
      await updatePermanentQueueMessage(interaction.guild!);
    } else {
      await interaction.editReply({ content: '⚠️ Você não está na fila.' });
    }
    return;
  }

  // 2. Botão Lista de Jogadores na Fila
  if (customId === 'queue_players') {
    await interaction.deferReply({ ephemeral: true });
    if (generalQueue.length === 0) {
      await interaction.editReply({ content: '📊 A fila está vazia no momento.' });
      return;
    }

    const lines = generalQueue.map(
      (p, i) => `${i + 1}. <@${p.userId}> (**${p.displayName || p.riotName || p.tag}**) • \`${p.riotName ? `${p.riotName}#${p.riotTag}` : p.tag}\` • Rotas: \`${p.lanes.join(', ')}\``
    );

    await interaction.editReply({
      content: `👥 **Jogadores na Fila (${generalQueue.length}/10):**\n${lines.join('\n')}`,
    });
    return;
  }

  // 3. Botão Entrar na Fila
  if (customId === 'queue_enter') {
    await interaction.deferReply({ ephemeral: true });
    try {
      // Verifica se o jogador tem conta vinculada
      const profileRes = await fetch(`${API_BASE_URL}/api/players/${userId}`);
      if (!profileRes.ok) {
        await interaction.editReply({
          content: '❌ Você precisa vincular seu Riot ID antes de entrar na fila! Use `/vincular`.',
        });
        return;
      }

      const profileData = await profileRes.json();
      const profile = profileData.profile;

      // Verifica se tem rotas definidas
      const registeredLanes: string[] = profile?.registeredLanes || [];
      if (registeredLanes.length === 0) {
        await interaction.editReply({
          content: '⚠️ Você precisa definir suas preferências de rotas antes de entrar na fila! Use `/rotas` (Ex: `/rotas rotas:TOP, MID`).',
        });
        return;
      }

      // Verifica se já está na fila
      if (generalQueue.some((p) => p.userId === userId)) {
        await interaction.editReply({
          content: '⚠️ Você já está na fila! Aguarde os outros jogadores entrarem.',
        });
        return;
      }

      // Obtém o apelido (displayName) no servidor
      const guildMember = interaction.guild ? await interaction.guild.members.fetch(userId).catch(() => null) : null;
      const displayName = guildMember?.displayName || profile?.riotGameName || interaction.user.displayName || interaction.user.tag;

      // Adiciona na fila geral
      generalQueue.push({
        userId,
        tag: interaction.user.tag,
        displayName,
        riotName: profile?.riotGameName,
        riotTag: profile?.riotTagLine,
        lanes: registeredLanes,
      });

      await interaction.editReply({
        content: `🎯 Você entrou na fila! Rotas configuradas: **${registeredLanes.join(', ')}** (${generalQueue.length}/10)`,
      });

      // Atualiza o painel da fila em tempo real
      await updatePermanentQueueMessage(interaction.guild!);

      // Se atingiu 10 jogadores, fecha a fila e inicia a partida com balanceamento MMR e atribuição de rotas
      if (generalQueue.length >= 10) {
        const matchPlayers: string[] = [];
        for (let i = 0; i < 10; i++) {
          const p = generalQueue.shift();
          if (p) matchPlayers.push(p.userId);
        }

        await updatePermanentQueueMessage(interaction.guild!);
        await createMatchRoom(interaction.guild!, matchPlayers, currentQueueMode);
      }
    } catch (err: any) {
      await interaction.editReply({ content: `❌ Erro ao entrar na fila: ${err.message}` });
    }
  }

  // ==========================================
  // BOTÕES DA FILA DE VALORANT
  // ==========================================

  if (customId === 'val_ranking_refresh') {
    await interaction.deferReply({ ephemeral: true });
    try {
      if (interaction.guild) {
        await updatePermanentValRankingMessage(interaction.guild);
      }
      await interaction.editReply({ content: '🔄 Ranking de Valorant atualizado!' });
    } catch (err: any) {
      await interaction.editReply({ content: `❌ Erro: ${err.message}` });
    }
    return;
  }

  if (customId === 'val_queue_leave') {
    await interaction.deferReply({ ephemeral: true });
    const idx = valQueue.findIndex((p) => p.userId === userId);
    if (idx !== -1) {
      valQueue.splice(idx, 1);
      await interaction.editReply({ content: '🚪 Você saiu da fila de Valorant.' });
      await updatePermanentValQueueMessage(interaction.guild!);
    } else {
      await interaction.editReply({ content: '⚠️ Você não está na fila de Valorant.' });
    }
    return;
  }

  if (customId === 'val_queue_players') {
    await interaction.deferReply({ ephemeral: true });
    if (valQueue.length === 0) {
      await interaction.editReply({ content: '📊 A fila de Valorant está vazia no momento.' });
      return;
    }

    const lines = valQueue.map(
      (p, i) => `${i + 1}. <@${p.userId}> (**${p.displayName || p.riotName || p.tag}**) • \`${p.riotName ? `${p.riotName}#${p.riotTag}` : p.tag}\` • Elo: \`${p.valTier || 'UNRANKED'}\` (MMR ${p.valMmr || 1200})`
    );

    await interaction.editReply({
      content: `👥 **Jogadores na Fila de Valorant (${valQueue.length}/10):**\n${lines.join('\n')}`,
    });
    return;
  }

  if (customId === 'val_queue_enter') {
    await interaction.deferReply({ ephemeral: true });
    try {
      const profileRes = await fetch(`${API_BASE_URL}/api/val/players/${userId}`);
      if (!profileRes.ok) {
        await interaction.editReply({
          content: '❌ Você precisa vincular sua conta de Valorant antes de entrar na fila! Use `/vincular-val`. (O cadastro é independente do LoL)',
        });
        return;
      }

      const profileData = await profileRes.json();
      const profile = profileData.profile;

      if (valQueue.some((p) => p.userId === userId)) {
        await interaction.editReply({
          content: '⚠️ Você já está na fila de Valorant! Aguarde os outros jogadores entrarem.',
        });
        return;
      }

      const guildMember = interaction.guild ? await interaction.guild.members.fetch(userId).catch(() => null) : null;
      const displayName = guildMember?.displayName || profile?.riotGameName || interaction.user.displayName || interaction.user.tag;

      valQueue.push({
        userId,
        tag: interaction.user.tag,
        displayName,
        riotName: profile?.riotGameName,
        riotTag: profile?.riotTagLine,
        valTier: profile?.valRankTier,
        valMmr: profile?.internalMmr,
      });

      await interaction.editReply({
        content: `🎯 Você entrou na fila de Valorant! (${valQueue.length}/10 jogadores)`,
      });

      await updatePermanentValQueueMessage(interaction.guild!);

      if (valQueue.length >= 10) {
        const matchPlayers: string[] = [];
        for (let i = 0; i < 10; i++) {
          const p = valQueue.shift();
          if (p) matchPlayers.push(p.userId);
        }

        await updatePermanentValQueueMessage(interaction.guild!);
        await createValMatchRoom(interaction.guild!, matchPlayers, currentValQueueMode);
      }
    } catch (err: any) {
      await interaction.editReply({ content: `❌ Erro ao entrar na fila de Valorant: ${err.message}` });
    }
  }
}

async function createMatchRoom(guild: Guild, playerIds: string[], mode: GameMode, moveVoice: boolean = true) {
  try {
    const res = await fetch(`${API_BASE_URL}/api/matches/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerIds, mode }),
    });

    const data = await res.json();
    if (!res.ok) {
      console.error('Erro ao criar partida:', data);
      return;
    }

    activeMatchesCount++;
    await updatePermanentQueueMessage(guild);

    const match = data.match;
    const matchId = match.id;

    // Cria canais de texto e voz dinâmicos
    const everyoneRole = guild.roles.everyone;
    const category = await guild.channels.create({
      name: `🎮 INHOUSE #${matchId.toUpperCase()}`,
      type: ChannelType.GuildCategory,
    });

    const uniquePlayerIds = Array.from(new Set(playerIds));
    const permissionOverwrites: any[] = [
      { id: everyoneRole.id, deny: [PermissionFlagsBits.ViewChannel] },
    ];

    for (const pid of uniquePlayerIds) {
      permissionOverwrites.push({
        id: pid,
        type: 1, // 1 = Member (OverwriteType.Member)
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages],
      });
    }

    const textChannel = await guild.channels.create({
      name: `〔💬〕lobby-${matchId}`,
      type: ChannelType.GuildText,
      parent: category.id,
      permissionOverwrites,
    });

    matchTextChannels.set(matchId, textChannel.id);

    const blueVoice = await guild.channels.create({
      name: `🔊 Time Azul - #${matchId}`,
      type: ChannelType.GuildVoice,
      parent: category.id,
    });

    const redVoice = await guild.channels.create({
      name: `🔊 Time Vermelho - #${matchId}`,
      type: ChannelType.GuildVoice,
      parent: category.id,
    });

    // Busca os apelidos (display names) do servidor para os jogadores da partida
    const blueTeamWithNicknames = await Promise.all(
      match.blueTeam.map(async (s: any) => {
        const member = await guild.members.fetch(s.player.discordId).catch(() => null);
        const displayName = member?.displayName || s.player.riotGameName || s.player.discordTag;
        return { ...s, displayName };
      })
    );

    const redTeamWithNicknames = await Promise.all(
      match.redTeam.map(async (s: any) => {
        const member = await guild.members.fetch(s.player.discordId).catch(() => null);
        const displayName = member?.displayName || s.player.riotGameName || s.player.discordTag;
        return { ...s, displayName };
      })
    );

    // Gera link OP.GG Multi-search formatado corretamente sem quebras em espaços
    const blueSummoners = match.blueTeam
      .map((s: any) => encodeURIComponent(`${s.player.riotGameName}#${s.player.riotTagLine}`))
      .join(',');
    const redSummoners = match.redTeam
      .map((s: any) => encodeURIComponent(`${s.player.riotGameName}#${s.player.riotTagLine}`))
      .join(',');
    const blueOpgg = `https://www.op.gg/multisearch/br?summoners=${blueSummoners}`;
    const redOpgg = `https://www.op.gg/multisearch/br?summoners=${redSummoners}`;

    const draftBase = (process.env.WEB_DRAFT_URL || 'http://localhost:5173').replace(/\/+$/, '');
    const blueCaptainLink = `${draftBase}/#/draft/${matchId}?token=${match.blueCaptainToken}`;
    const redCaptainLink = `${draftBase}/#/draft/${matchId}?token=${match.redCaptainToken}`;
    const spectatorLink = `${draftBase}/#/draft/${matchId}?token=${match.spectatorToken}`;

    const blueCaptain = blueTeamWithNicknames.find((s: any) => s.isCaptain) || blueTeamWithNicknames[0];
    const redCaptain = redTeamWithNicknames.find((s: any) => s.isCaptain) || redTeamWithNicknames[0];

    const embed = new EmbedBuilder()
      .setTitle(`⚔️ Partida Formada - #${matchId.toUpperCase()}`)
      .setDescription(
        `**Sala no LoL**: \`${match.roomName}\` | **Senha**: \`${match.roomPassword}\`\n\n` +
        `👑 **Capitão Azul:** <@${blueCaptain.player.discordId}> (**${blueCaptain.displayName}**)\n` +
        `👑 **Capitão Vermelho:** <@${redCaptain.player.discordId}> (**${redCaptain.displayName}**)\n\n` +
        `**🔵 Time Azul:**\n` +
        blueTeamWithNicknames
          .map((s: any) => `${s.isCaptain ? '👑 ' : ''}<@${s.player.discordId}> (**${s.displayName}**) • \`${s.assignedLane}\` • ${s.player.riotGameName}#${s.player.riotTagLine}`)
          .join('\n') +
        `\n📊 [OP.GG Time Azul](${blueOpgg})\n\n` +
        `**🔴 Time Vermelho:**\n` +
        redTeamWithNicknames
          .map((s: any) => `${s.isCaptain ? '👑 ' : ''}<@${s.player.discordId}> (**${s.displayName}**) • \`${s.assignedLane}\` • ${s.player.riotGameName}#${s.player.riotTagLine}`)
          .join('\n') +
        `\n📊 [OP.GG Time Vermelho](${redOpgg})\n\n` +
        `**Links do Draft:**\n` +
        `🔵 [Entrar como Capitão Azul](${blueCaptainLink})\n` +
        `🔴 [Entrar como Capitão Vermelho](${redCaptainLink})\n` +
        `👁️ [Assistir como Espectador](${spectatorLink})`
      )
      .setColor('#38bdf8');

    await textChannel.send({
      content: `📢 **Atenção:** Os capitães da partida são <@${blueCaptain.player.discordId}> (Time Azul) e <@${redCaptain.player.discordId}> (Time Vermelho)! Acessem o link do draft para iniciar.`,
      embeds: [embed],
    });

    // Move os jogadores para os respectivos canais de voz apenas se moveVoice for true
    if (moveVoice) {
      for (const slot of match.blueTeam) {
        try {
          const member = await guild.members.fetch(slot.player.discordId);
          if (member.voice.channel) {
            await member.voice.setChannel(blueVoice);
          }
        } catch (err) {
          // Ignora se não estiver em canal de voz
        }
      }

      for (const slot of match.redTeam) {
        try {
          const member = await guild.members.fetch(slot.player.discordId);
          if (member.voice.channel) {
            await member.voice.setChannel(redVoice);
          }
        } catch (err) {
          // Ignora se não estiver em canal de voz
        }
      }
    }
  } catch (err) {
    console.error('Erro ao instanciar sala da partida:', err);
  }
}

async function syncLaneRoles(guild: Guild, memberId: string, lanes: Lane[]) {
  const member = await guild.members.fetch(memberId).catch(() => null);
  if (!member) return;

  const rolePrefix = 'Rota: ';
  for (const lane of ['TOP', 'JUNGLE', 'MID', 'ADC', 'SUPPORT'] as Lane[]) {
    const roleName = `${rolePrefix}${lane}`;
    let role = guild.roles.cache.find((r) => r.name.toLowerCase() === roleName.toLowerCase());
    if (!role) {
      role = await guild.roles.create({ name: roleName, color: '#3b82f6', reason: 'Role de Inhouse Lane' });
    }

    if (lanes.includes(lane) || lanes.includes('FILL')) {
      if (!member.roles.cache.has(role.id)) await member.roles.add(role);
    } else {
      if (member.roles.cache.has(role.id)) await member.roles.remove(role);
    }
  }
}

// Limpa canais e retorna jogadores para a sala de espera após o término da partida
async function cleanupMatchChannelsAndReturnPlayers(guild: Guild, matchId: string, immediate = false) {
  try {
    const cleanMatchId = matchId.replace(/^#/, '');

    // 1. Busca a sala de espera configurada
    const res = await fetch(`${API_BASE_URL}/api/settings`);
    const data = await res.json();
    const waitingRoomId = data.settings?.waitingRoomVoiceId;

    // 2. Localiza os canais de voz da partida
    const blueVoice = guild.channels.cache.find(
      (c) => c.type === ChannelType.GuildVoice && c.name.toLowerCase().includes(`azul - #${cleanMatchId.toLowerCase()}`)
    );
    const redVoice = guild.channels.cache.find(
      (c) => c.type === ChannelType.GuildVoice && c.name.toLowerCase().includes(`vermelho - #${cleanMatchId.toLowerCase()}`)
    );

    // 3. Move jogadores de volta para a waiting room
    if (waitingRoomId) {
      const waitingRoom = await guild.channels.fetch(waitingRoomId).catch(() => null);
      if (waitingRoom && waitingRoom.type === ChannelType.GuildVoice) {
        const voices = [blueVoice, redVoice].filter(Boolean);
        for (const voice of voices) {
          if (voice && voice.isVoiceBased()) {
            for (const [_, member] of voice.members) {
              await member.voice.setChannel(waitingRoom).catch(() => null);
            }
          }
        }
      }
    }

    const deleteChannels = async () => {
      try {
        // Busca os canais direto da API para evitar cache desatualizado
        const channels = await guild.channels.fetch();
        for (const [_, channel] of channels) {
          if (
            channel &&
            (channel.name.toLowerCase().includes(cleanMatchId.toLowerCase()) ||
              channel.name.toLowerCase().includes(matchId.toLowerCase()))
          ) {
            await channel.delete().catch(() => null);
          }
        }
      } catch (err) {
        console.error('Erro ao deletar canais da partida:', err);
      }
    };

    if (immediate) {
      // Agenda para 3 segundos no modo imediato, garantindo que respostas de interação (editReply) terminem antes de excluir o canal
      setTimeout(deleteChannels, 3000);
    } else {
      // 4. Agenda a exclusão das salas temporárias em 2 minutos após vitória/derrota para ver o placar
      setTimeout(deleteChannels, 120000);
    }
  } catch (err) {
    console.error('Erro no cleanupMatchChannelsAndReturnPlayers:', err);
  }
}

// Função para construir o Embed e os Botões estilo NKN Inhouse com o Banner NKN
async function buildQueueEmbedAndButtons(imageUrl?: string) {
  const totalInQueue = generalQueue.length;

  const modeLabels: Record<GameMode, string> = {
    RANKED_AUTO: 'Ranked Competitiva (Auto MMR)',
    RANKED_CAPTAIN: 'Capitães (Draft com Capitães)',
    CASUAL_ARAM_ZOACAO: 'ARAM / Zoação (Casual)',
  };

  const modeTitle = modeLabels[currentQueueMode] || currentQueueMode;

  const playerList =
    totalInQueue > 0
      ? generalQueue
          .map((p, i) => `\`${i + 1}.\` <@${p.userId}> (${p.riotName ? `${p.riotName}#${p.riotTag}` : p.tag}) • \`${p.lanes.join(', ')}\``)
          .join('\n')
      : '*(Nenhum jogador na fila no momento)*';

  const embed = new EmbedBuilder()
    .setTitle(`🥷 Fila NKN Inhouse — (${totalInQueue}/10 Jogadores)`)
    .setDescription(
      `🏆 **Modo Atual:** \`${modeTitle}\`\n` +
      `📌 *A seleção de rotas e equipes é feita automaticamente via MMR com base no seu \`/rotas\`.*\n\n` +
      `👥 **Jogadores na Fila (${totalInQueue}/10):**\n${playerList}\n\n` +
      `• 🕹️ \`${activeMatchesCount * 10} jogadores\` em partida no momento`
    )
    .setColor('#7c3aed')
    .setFooter({ text: 'Fila NKN Inhouse • Requer Riot ID (/vincular) e rotas salvas (/rotas)' });

  const finalImageUrl = imageUrl || cachedBannerAttachmentUrl;
  const files: AttachmentBuilder[] = [];

  if (finalImageUrl) {
    embed.setImage(finalImageUrl);
  } else {
    const bannerPath = path.resolve(__dirname, '../assets/queue_banner.png');
    if (fs.existsSync(bannerPath)) {
      files.push(new AttachmentBuilder(bannerPath, { name: 'queue_banner.png' }));
      embed.setImage('attachment://queue_banner.png');
    }
  }

  // Controles da Fila: Entrar, Sair, Ver Jogadores
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('queue_enter')
      .setLabel('Entrar na Fila')
      .setStyle(ButtonStyle.Success)
      .setEmoji('🎯'),
    new ButtonBuilder()
      .setCustomId('queue_leave')
      .setLabel('Sair da Fila')
      .setStyle(ButtonStyle.Danger)
      .setEmoji('🚪'),
    new ButtonBuilder()
      .setCustomId('queue_players')
      .setLabel('Lista de Jogadores')
      .setStyle(ButtonStyle.Secondary)
      .setEmoji('👥')
  );

  return { embeds: [embed], components: [row], files };
}

// Atualiza a mensagem permanente existente ou recupera ela
async function updatePermanentQueueMessage(guild: Guild) {
  try {
    if (!permanentQueueChannelId || !permanentQueueMessageId) {
      const sRes = await fetch(`${API_BASE_URL}/api/settings`).catch(() => null);
      if (sRes && sRes.ok) {
        const sData = await sRes.json();
        if (sData.settings?.queueChannelId && sData.settings?.queueMessageId) {
          permanentQueueChannelId = sData.settings.queueChannelId;
          permanentQueueMessageId = sData.settings.queueMessageId;
        }
      }
    }

    if (!permanentQueueChannelId || !permanentQueueMessageId) return;

    const channel = await guild.channels.fetch(permanentQueueChannelId).catch(() => null);
    if (!channel || !channel.isTextBased() || !('messages' in channel)) return;

    const message = await (channel as any).messages.fetch(permanentQueueMessageId).catch(() => null);
    if (!message) return;

    // Se já tiver attachment na mensagem original, armazena para manter cache
    if (!cachedBannerAttachmentUrl && message.attachments.size > 0) {
      cachedBannerAttachmentUrl = message.attachments.first()?.url || null;
    }

    const payload = await buildQueueEmbedAndButtons(cachedBannerAttachmentUrl || undefined);
    await message.edit({
      embeds: payload.embeds,
      components: payload.components,
    });
  } catch (err) {
    console.error('Erro ao atualizar mensagem permanente da fila:', err);
  }
}

// Constrói o Embed e os Botões do Painel Permanente de Ranking
async function buildRankingEmbedAndButtons() {
  const res = await fetch(`${API_BASE_URL}/api/leaderboard`);
  const data = await res.json();

  let description = 'Nenhum jogador registrado no ranking até o momento.';

  if (res.ok && data.leaderboard && data.leaderboard.length > 0) {
    const list = data.leaderboard.slice(0, 20);
    const rows = list.map((p: any, idx: number) => {
      let badge: string;
      if (idx === 0) badge = '🥇';
      else if (idx === 1) badge = '🥈';
      else if (idx === 2) badge = '🥉';
      else badge = `\`#${String(idx + 1).padStart(2, '0')}\``;

      const totalGames = p.matchesPlayed || (p.wins + p.losses) || 0;
      const winrate = totalGames > 0 ? Math.round(((p.wins || 0) / totalGames) * 100) : 0;
      const nameTag = p.riotGameName
        ? `${p.riotGameName}#${p.riotTagLine || 'BR1'}`
        : p.discordTag || `Jogador`;

      const userMention = p.discordId ? ` (<@${p.discordId}>)` : '';
      return `${badge} **${nameTag}**${userMention}\n` +
             `> **${p.wins || 0}V** ${p.losses || 0}D • \`${winrate}%\` WR • MMR \`${p.internalMmr || 1200}\``;
    });
    description = rows.join('\n\n');
  }

  const embed = new EmbedBuilder()
    .setTitle('🏆 LEADERBOARD - COMUNIDADE NUKENIN')
    .setDescription(
      '*Classificação oficial ordenada pelo número de vitórias.*\n' +
      '*Atualizada automaticamente após cada partida.*\n\n' +
      description
    )
    .setColor('#f59e0b')
    .setFooter({ text: 'Inhouse Nukenin • Atualização em tempo real pós-jogo' })
    .setTimestamp();

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('ranking_refresh')
      .setLabel('Atualizar Ranking')
      .setStyle(ButtonStyle.Primary)
  );

  return { embeds: [embed], components: [row] };
}

// Atualiza a mensagem permanente existente do ranking ou recupera ela
async function updatePermanentRankingMessage(guild: Guild) {
  try {
    if (!permanentRankingChannelId || !permanentRankingMessageId) {
      const sRes = await fetch(`${API_BASE_URL}/api/settings`).catch(() => null);
      if (sRes && sRes.ok) {
        const sData = await sRes.json();
        if (sData.settings?.rankingChannelId && sData.settings?.rankingMessageId) {
          permanentRankingChannelId = sData.settings.rankingChannelId;
          permanentRankingMessageId = sData.settings.rankingMessageId;
        }
      }
    }

    if (!permanentRankingChannelId || !permanentRankingMessageId) return;

    const channel = await guild.channels.fetch(permanentRankingChannelId).catch(() => null);
    if (!channel || !channel.isTextBased() || !('messages' in channel)) return;

    const message = await (channel as any).messages.fetch(permanentRankingMessageId).catch(() => null);
    if (!message) return;

    const payload = await buildRankingEmbedAndButtons();
    await message.edit({
      embeds: payload.embeds,
      components: payload.components,
    });
    console.log('✅ Painel permanente do ranking auto-atualizado com sucesso pós-partida!');
  } catch (err) {
    console.error('Erro ao atualizar mensagem permanente do ranking:', err);
  }
}

// Constrói Embed e Menus de Seleção de Campeão e Rota para o Lobby da Partida
function buildLobbySelectionPayload(match: any) {
  const matchId = match.id;

  // Extrai lista única de campeões pickados no draft pelos dois times
  const pickedChamps: { name: string; id: string }[] = [];
  const addPick = (slot: any) => {
    if (slot && slot.championName && !pickedChamps.some((c) => c.name.toLowerCase() === slot.championName.toLowerCase())) {
      pickedChamps.push({ name: slot.championName, id: slot.championId || slot.championName });
    }
  };

  (match.blueTeam || []).forEach(addPick);
  (match.redTeam || []).forEach(addPick);

  const formatTeamSlots = (slots: any[], teamName: string) => {
    return slots
      .map((s) => {
        const champ = s.championName ? `**${s.championName}**` : '*(Pendente)*';
        const lane = s.assignedLane ? `\`${s.assignedLane}\`` : '`FILL`';
        return `> <@${s.player.discordId}>: ${champ} • Rota: ${lane}`;
      })
      .join('\n');
  };

  const blueText = (match.blueTeam && match.blueTeam.length > 0)
    ? formatTeamSlots(match.blueTeam, 'Time Azul')
    : '> *(Sem jogadores)*';
  const redText = (match.redTeam && match.redTeam.length > 0)
    ? formatTeamSlots(match.redTeam, 'Time Vermelho')
    : '> *(Sem jogadores)*';

  const embed = new EmbedBuilder()
    .setTitle(`🎯 CONFIRMAÇÃO DE CAMPEÃO & ROTA — #${matchId.toUpperCase()}`)
    .setDescription(
      `Jogadores, confirmem abaixo o **campeão** e a **rota** que vocês vão jogar!\n` +
      `*Esses dados serão utilizados para registrar seu Winrate por Rota e Campeão no \`/perfil\`.*\n\n` +
      `**🔵 Time Azul:**\n${blueText}\n\n` +
      `**🔴 Time Vermelho:**\n${redText}`
    )
    .setColor('#3b82f6')
    .setFooter({ text: 'Inhouse Nukenin • Selecione seu campeão e sua rota nos menus abaixo' })
    .setTimestamp();

  const components: any[] = [];

  // Menu 1: Escolha do Campeão (dentre os campeões pickados no draft)
  if (pickedChamps.length > 0) {
    const champSelect = new StringSelectMenuBuilder()
      .setCustomId(`match_select_champ_${matchId}`)
      .setPlaceholder('👉 Selecione o seu Campeão...')
      .addOptions(
        pickedChamps.map((c) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(c.name)
            .setValue(c.name)
            .setDescription(`Confirmar escolha de ${c.name}`)
        )
      );
    components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(champSelect));
  }

  // Menu 2: Escolha da Rota
  const laneSelect = new StringSelectMenuBuilder()
    .setCustomId(`match_select_lane_${matchId}`)
    .setPlaceholder('👉 Selecione a sua Rota...')
    .addOptions([
      new StringSelectMenuOptionBuilder().setLabel('TOP').setValue('TOP').setDescription('Rota do Topo'),
      new StringSelectMenuOptionBuilder().setLabel('JUNGLE').setValue('JUNGLE').setDescription('Selva'),
      new StringSelectMenuOptionBuilder().setLabel('MID').setValue('MID').setDescription('Rota do Meio'),
      new StringSelectMenuOptionBuilder().setLabel('ADC').setValue('ADC').setDescription('Atirador / Bot'),
      new StringSelectMenuOptionBuilder().setLabel('SUPPORT').setValue('SUPPORT').setDescription('Suporte'),
    ]);
  components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(laneSelect));

  return { embeds: [embed], components };
}

// Envia o painel interativo no canal do lobby da partida
async function sendLobbySelectionPanel(channel: any, match: any) {
  try {
    const payload = buildLobbySelectionPayload(match);
    await channel.send(payload);
  } catch (err) {
    console.error('[Discord Bot] Erro ao enviar painel de seleção de campeão/rota no lobby:', err);
  }
}

// Trata as seleções feitas pelos jogadores nos menus interativos do lobby
async function handleSelectMenuInteraction(interaction: any) {
  const customId = interaction.customId;
  const userId = interaction.user.id;

  if (customId.startsWith('lsson_draft_pick_')) {
    await handleLssonDraftPick(interaction);
    return;
  }

  if (customId.startsWith('match_select_champ_')) {
    const matchId = customId.replace('match_select_champ_', '');
    const selectedChampionName = interaction.values[0];

    await interaction.deferReply({ ephemeral: true });

    try {
      const res = await fetch(`${API_BASE_URL}/api/matches/${matchId}/player-selection`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          discordId: userId,
          championName: selectedChampionName,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        await interaction.editReply({ content: `❌ ${data.message || 'Erro ao registrar campeão.'}` });
        return;
      }

      await interaction.editReply({
        content: `✅ Campeão **${selectedChampionName}** confirmado para você na partida **#${matchId.toUpperCase()}**!`,
      });

      // Atualiza a mensagem pública do lobby com o status atualizado
      const updatedMatch = data.match;
      const updatedPayload = buildLobbySelectionPayload(updatedMatch);
      await interaction.message.edit({
        embeds: updatedPayload.embeds,
        components: updatedPayload.components,
      });
    } catch (e: any) {
      console.error('Erro ao processar seleção de campeão:', e);
      await interaction.editReply({ content: `❌ Falha ao salvar campeão: ${e.message}` });
    }
    return;
  }

  if (customId.startsWith('match_select_lane_')) {
    const matchId = customId.replace('match_select_lane_', '');
    const selectedLane = interaction.values[0] as Lane;

    await interaction.deferReply({ ephemeral: true });

    try {
      const res = await fetch(`${API_BASE_URL}/api/matches/${matchId}/player-selection`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          discordId: userId,
          lane: selectedLane,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        await interaction.editReply({ content: `❌ ${data.message || 'Erro ao registrar rota.'}` });
        return;
      }

      await interaction.editReply({
        content: `✅ Rota \`${selectedLane}\` confirmada para você na partida **#${matchId.toUpperCase()}**!`,
      });

      // Atualiza a mensagem pública do lobby com o status atualizado
      const updatedMatch = data.match;
      const updatedPayload = buildLobbySelectionPayload(updatedMatch);
      await interaction.message.edit({
        embeds: updatedPayload.embeds,
        components: updatedPayload.components,
      });
    } catch (e: any) {
      console.error('Erro ao processar seleção de rota:', e);
      await interaction.editReply({ content: `❌ Falha ao salvar rota: ${e.message}` });
    }
    return;
  }

  // Interação do Map Veto de Valorant (Seleção de Ban de Mapa)
  if (customId.startsWith('val_veto_ban_')) {
    const matchId = customId.replace('val_veto_ban_', '');
    const selectedMap = interaction.values[0];
    await handleValVetoAction(interaction, matchId, 'BAN', selectedMap);
    return;
  }

  // Interação do Map Veto de Valorant (Escolha de Lado - Ataque / Defesa)
  if (customId.startsWith('val_veto_side_')) {
    const matchId = customId.replace('val_veto_side_', '');
    const chosenSide = interaction.values[0] as 'ATTACK' | 'DEFENSE';
    await handleValVetoAction(interaction, matchId, 'PICK_SIDE', undefined, chosenSide);
    return;
  }
}

// Trata a ação de Veto enviada por um capitão
async function handleValVetoAction(
  interaction: any,
  matchId: string,
  action: 'BAN' | 'PICK_SIDE',
  mapName?: string,
  chosenSide?: 'ATTACK' | 'DEFENSE'
) {
  await interaction.deferReply({ ephemeral: true });

  try {
    const matchRes = await fetch(`${API_BASE_URL}/api/matches/${matchId}`);
    if (!matchRes.ok) {
      await interaction.editReply({ content: '❌ Partida não encontrada.' });
      return;
    }

    const { match } = await matchRes.json();
    const userId = interaction.user.id;

    // Descobre se o jogador é capitão de algum dos times
    const isBlueCaptain = match.blueTeam.some((s: any) => s.player.discordId === userId && s.isCaptain);
    const isRedCaptain = match.redTeam.some((s: any) => s.player.discordId === userId && s.isCaptain);

    if (!isBlueCaptain && !isRedCaptain) {
      await interaction.editReply({ content: '⚠️ Apenas os capitães dos times podem realizar bans e escolher lados no Map Veto.' });
      return;
    }

    const userTeam: 'BLUE' | 'RED' = isBlueCaptain ? 'BLUE' : 'RED';

    const res = await fetch(`${API_BASE_URL}/api/val/matches/${matchId}/veto-action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        team: userTeam,
        action,
        mapName,
        chosenSide,
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      await interaction.editReply({ content: `⚠️ ${data.message || 'Erro ao processar ação de veto.'}` });
      return;
    }

    const updatedMatch = data.match;
    const payload = buildValVetoPayload(updatedMatch);

    await interaction.message.edit({
      embeds: payload.embeds,
      components: payload.components,
    });

    if (action === 'BAN') {
      await interaction.editReply({ content: `🔨 Mapa **${mapName}** banido com sucesso pelo Time ${userTeam === 'BLUE' ? 'Azul' : 'Vermelho'}!` });
    } else {
      await interaction.editReply({ content: `🎯 Lado **${chosenSide === 'ATTACK' ? 'Ataque' : 'Defesa'}** escolhido pelo Time ${userTeam === 'BLUE' ? 'Azul' : 'Vermelho'}!` });
    }
  } catch (err: any) {
    console.error('Erro no handleValVetoAction:', err);
    await interaction.editReply({ content: `❌ Falha: ${err.message}` });
  }
}

// Constrói o Embed e os Botões do Painel Permanente da Fila de Valorant
async function buildValQueueEmbedAndButtons(imageUrl?: string) {
  const totalInQueue = valQueue.length;

  const modeLabels: Record<ValGameMode, string> = {
    VAL_MMR_AUTO: 'Balanceamento Automático por MMR',
    VAL_CAPTAINS: 'Modo Capitães (Draft de Jogadores)',
  };

  const modeTitle = modeLabels[currentValQueueMode] || currentValQueueMode;

  const playerList =
    totalInQueue > 0
      ? valQueue
          .map((p, i) => `\`${i + 1}.\` <@${p.userId}> (${p.riotName ? `${p.riotName}#${p.riotTag}` : p.tag}) • Elo: \`${p.valTier || 'UNRANKED'}\` (MMR ${p.valMmr || 1200})`)
          .join('\n')
      : '*(Nenhum jogador na fila de Valorant no momento)*';

  const embed = new EmbedBuilder()
    .setTitle(`🎯 Fila NKN Valorant Inhouse — (${totalInQueue}/10 Jogadores)`)
    .setDescription(
      `🏆 **Modo Atual:** \`${modeTitle}\`\n` +
      `📌 *A separação de equipes é feita equilibrando o MMR de Valorant e elegendo capitães para o Map Veto.*\n\n` +
      `👥 **Jogadores na Fila (${totalInQueue}/10):**\n${playerList}\n\n` +
      `• 🕹️ \`${activeMatchesCount * 10} jogadores\` em partida no momento`
    )
    .setColor('#ef4444')
    .setFooter({ text: 'Fila NKN Valorant • Requer Riot ID de Valorant (/vincular-val)' });

  const finalImageUrl = imageUrl || cachedValBannerAttachmentUrl;
  const files: AttachmentBuilder[] = [];

  if (finalImageUrl) {
    embed.setImage(finalImageUrl);
  }

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('val_queue_enter')
      .setLabel('Entrar na Fila (Valorant)')
      .setStyle(ButtonStyle.Success)
      .setEmoji('🎯'),
    new ButtonBuilder()
      .setCustomId('val_queue_leave')
      .setLabel('Sair da Fila')
      .setStyle(ButtonStyle.Danger)
      .setEmoji('🚪'),
    new ButtonBuilder()
      .setCustomId('val_queue_players')
      .setLabel('Lista de Jogadores')
      .setStyle(ButtonStyle.Secondary)
      .setEmoji('👥')
  );

  return { embeds: [embed], components: [row], files };
}

// Atualiza a mensagem permanente da Fila de Valorant
async function updatePermanentValQueueMessage(guild: Guild) {
  try {
    if (!permanentValQueueChannelId || !permanentValQueueMessageId) {
      const sRes = await fetch(`${API_BASE_URL}/api/settings`).catch(() => null);
      if (sRes && sRes.ok) {
        const sData = await sRes.json();
        if (sData.settings?.valQueueChannelId && sData.settings?.valQueueMessageId) {
          permanentValQueueChannelId = sData.settings.valQueueChannelId;
          permanentValQueueMessageId = sData.settings.valQueueMessageId;
        }
      }
    }

    if (!permanentValQueueChannelId || !permanentValQueueMessageId) return;

    const channel = await guild.channels.fetch(permanentValQueueChannelId).catch(() => null);
    if (!channel || !channel.isTextBased() || !('messages' in channel)) return;

    const message = await (channel as any).messages.fetch(permanentValQueueMessageId).catch(() => null);
    if (!message) return;

    const payload = await buildValQueueEmbedAndButtons(cachedValBannerAttachmentUrl || undefined);
    await message.edit({
      embeds: payload.embeds,
      components: payload.components,
    });
  } catch (err) {
    console.error('Erro ao atualizar mensagem permanente da fila de Valorant:', err);
  }
}

// Constrói o Embed e os Botões do Ranking de Valorant
async function buildValRankingEmbedAndButtons() {
  const res = await fetch(`${API_BASE_URL}/api/val/leaderboard`);
  const data = await res.json();

  let description = 'Nenhum jogador registrado no ranking de Valorant até o momento.';

  if (res.ok && data.leaderboard && data.leaderboard.length > 0) {
    const list = data.leaderboard.slice(0, 20);
    const rows = list.map((p: any, idx: number) => {
      let badge: string;
      if (idx === 0) badge = '🥇';
      else if (idx === 1) badge = '🥈';
      else if (idx === 2) badge = '🥉';
      else badge = `\`#${String(idx + 1).padStart(2, '0')}\``;

      const totalGames = p.matchesPlayed || (p.wins + p.losses) || 0;
      const winrate = totalGames > 0 ? Math.round(((p.wins || 0) / totalGames) * 100) : 0;
      const nameTag = p.riotGameName
        ? `${p.riotGameName}#${p.riotTagLine || 'BR1'}`
        : p.discordTag || `Jogador`;

      const userMention = p.discordId ? ` (<@${p.discordId}>)` : '';
      return `${badge} **${nameTag}**${userMention}\n` +
             `> **${p.wins || 0}V** ${p.losses || 0}D • \`${winrate}%\` WR • Elo: \`${p.valRankTier || 'UNRANKED'}\` • MMR \`${p.internalMmr || 1200}\``;
    });
    description = rows.join('\n\n');
  }

  const embed = new EmbedBuilder()
    .setTitle('🏆 LEADERBOARD VALORANT - COMUNIDADE NUKENIN')
    .setDescription(
      '*Classificação oficial do modo Valorant ordenada por vitórias e MMR.*\n' +
      '*Atualizada automaticamente após cada partida.*\n\n' +
      description
    )
    .setColor('#ef4444')
    .setFooter({ text: 'Inhouse Nukenin Valorant • Atualização em tempo real' })
    .setTimestamp();

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('val_ranking_refresh')
      .setLabel('Atualizar Ranking Valorant')
      .setStyle(ButtonStyle.Primary)
  );

  return { embeds: [embed], components: [row] };
}

// Atualiza a mensagem permanente do ranking de Valorant
async function updatePermanentValRankingMessage(guild: Guild) {
  try {
    if (!permanentValRankingChannelId || !permanentValRankingMessageId) {
      const sRes = await fetch(`${API_BASE_URL}/api/settings`).catch(() => null);
      if (sRes && sRes.ok) {
        const sData = await sRes.json();
        if (sData.settings?.valRankingChannelId && sData.settings?.valRankingMessageId) {
          permanentValRankingChannelId = sData.settings.valRankingChannelId;
          permanentValRankingMessageId = sData.settings.valRankingMessageId;
        }
      }
    }

    if (!permanentValRankingChannelId || !permanentValRankingMessageId) return;

    const channel = await guild.channels.fetch(permanentValRankingChannelId).catch(() => null);
    if (!channel || !channel.isTextBased() || !('messages' in channel)) return;

    const message = await (channel as any).messages.fetch(permanentValRankingMessageId).catch(() => null);
    if (!message) return;

    const payload = await buildValRankingEmbedAndButtons();
    await message.edit({
      embeds: payload.embeds,
      components: payload.components,
    });
    console.log('✅ Painel permanente do ranking de Valorant atualizado com sucesso!');
  } catch (err) {
    console.error('Erro ao atualizar mensagem permanente do ranking de Valorant:', err);
  }
}

// Criação de Canais e Sala para Partida de Valorant
async function createValMatchRoom(guild: Guild, playerIds: string[], mode: ValGameMode) {
  try {
    const res = await fetch(`${API_BASE_URL}/api/val/matches/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerIds, mode }),
    });

    const data = await res.json();
    if (!res.ok) {
      console.error('Erro ao criar partida de Valorant:', data);
      return;
    }

    activeMatchesCount++;
    await updatePermanentValQueueMessage(guild);

    const match = data.match;
    const matchId = match.id;

    const everyoneRole = guild.roles.everyone;
    const category = await guild.channels.create({
      name: `🎯 VALORANT #${matchId.toUpperCase()}`,
      type: ChannelType.GuildCategory,
    });

    const uniquePlayerIds = Array.from(new Set(playerIds));
    const permissionOverwrites: any[] = [
      { id: everyoneRole.id, deny: [PermissionFlagsBits.ViewChannel] },
    ];

    for (const pid of uniquePlayerIds) {
      permissionOverwrites.push({
        id: pid,
        type: 1, // Member
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages],
      });
    }

    const textChannel = await guild.channels.create({
      name: `〔💬〕lobby-${matchId}`,
      type: ChannelType.GuildText,
      parent: category.id,
      permissionOverwrites,
    });

    matchTextChannels.set(matchId, textChannel.id);

    const blueVoice = await guild.channels.create({
      name: `🔊 Time Azul - #${matchId}`,
      type: ChannelType.GuildVoice,
      parent: category.id,
    });

    const redVoice = await guild.channels.create({
      name: `🔊 Time Vermelho - #${matchId}`,
      type: ChannelType.GuildVoice,
      parent: category.id,
    });

    const blueCaptain = match.blueTeam.find((s: any) => s.isCaptain) || match.blueTeam[0];
    const redCaptain = match.redTeam.find((s: any) => s.isCaptain) || match.redTeam[0];

    // Painel inicial de formação da partida
    const bluePlayersText = match.blueTeam
      .map((s: any) => `${s.isCaptain ? '👑 ' : ''}<@${s.player.discordId}> • ${s.player.riotGameName}#${s.player.riotTagLine} (\`${s.player.riotRankTier || 'UNRANKED'}\`)`)
      .join('\n');

    const redPlayersText = match.redTeam
      .map((s: any) => `${s.isCaptain ? '👑 ' : ''}<@${s.player.discordId}> • ${s.player.riotGameName}#${s.player.riotTagLine} (\`${s.player.riotRankTier || 'UNRANKED'}\`)`)
      .join('\n');

    const infoEmbed = new EmbedBuilder()
      .setTitle(`⚔️ PARTIDA DE VALORANT FORMADA - #${matchId.toUpperCase()}`)
      .setDescription(
        `**Lobby Personalizado**: \`${match.roomName}\` | **Senha**: \`${match.roomPassword}\`\n\n` +
        `👑 **Capitão Azul:** <@${blueCaptain.player.discordId}>\n` +
        `👑 **Capitão Vermelho:** <@${redCaptain.player.discordId}>\n\n` +
        `**🔵 Time Azul:**\n${bluePlayersText}\n\n` +
        `**🔴 Time Vermelho:**\n${redPlayersText}\n\n` +
        `📌 *Iniciando a fase de Map Veto (Veto de Mapas e Escolha de Lados) abaixo!*`
      )
      .setColor('#ef4444');

    await textChannel.send({
      content: `📢 **Partida de Valorant Pronta!** Capitães <@${blueCaptain.player.discordId}> e <@${redCaptain.player.discordId}>, façam os bans de mapas abaixo!`,
      embeds: [infoEmbed],
    });

    // Envia o painel interativo de Map Veto
    const vetoPayload = buildValVetoPayload(match);
    await textChannel.send(vetoPayload);
  } catch (err) {
    console.error('Erro ao criar partida de Valorant:', err);
  }
}

// Constrói a mensagem e dropdowns do Map Veto de Valorant
function buildValVetoPayload(match: any) {
  const matchId = match.id;
  const veto: ValMapVetoState = match.valMapVetoState;

  const blueCaptain = match.blueTeam.find((s: any) => s.isCaptain) || match.blueTeam[0];
  const redCaptain = match.redTeam.find((s: any) => s.isCaptain) || match.redTeam[0];

  const bannedList =
    veto.bannedMaps && veto.bannedMaps.length > 0
      ? veto.bannedMaps.map((b: any) => `❌ **${b.map}** *(Banido pelo Time ${b.bannedBy === 'BLUE' ? 'Azul' : 'Vermelho'})*`).join('\n')
      : '*(Nenhum mapa banido ainda)*';

  const poolList = veto.pool && veto.pool.length > 0 ? veto.pool.map((m: string) => `🗺️ **${m}**`).join(' • ') : '*(Decidido)*';

  let statusText = '';
  if (veto.step === 'FINISHED' && match.valSelectedMap) {
    const atkTeam = match.valAttackingTeam === 'BLUE' ? '🔵 Time Azul' : '🔴 Time Vermelho';
    const defTeam = match.valAttackingTeam === 'BLUE' ? '🔴 Time Vermelho' : '🔵 Time Azul';
    statusText = `🎉 **MAP VETO CONCLUÍDO!**\n\n` +
                 `🗺️ **Mapa Selecionado:** **${match.valSelectedMap.toUpperCase()}**\n` +
                 `⚔️ **Ataque Inicial:** ${atkTeam}\n` +
                 `🛡️ **Defesa Inicial:** ${defTeam}\n\n` +
                 `Criem o lobby personalizado no Valorant e usem \`/resultado\` ao final da partida!`;
  } else if (veto.step === 'SIDE_PICK') {
    const pickerCaptain = veto.deciderSidePicker === 'BLUE' ? `<@${blueCaptain.player.discordId}>` : `<@${redCaptain.player.discordId}>`;
    statusText = `🗺️ **Mapa Decidido:** **${match.valSelectedMap}**\n\n` +
                 `👉 **Vez de Escolha de Lado:** ${pickerCaptain} (Time ${veto.deciderSidePicker === 'BLUE' ? 'Azul' : 'Vermelho'}), escolha se seu time começa no **Ataque** ou na **Defesa**!`;
  } else {
    const turnCaptain = veto.currentTurnTeam === 'BLUE' ? `<@${blueCaptain.player.discordId}> (Time Azul)` : `<@${redCaptain.player.discordId}> (Time Vermelho)`;
    statusText = `👉 **Turno Atual de Ban:** ${turnCaptain}\nEscolha 1 mapa no menu abaixo para banir!`;
  }

  const embed = new EmbedBuilder()
    .setTitle(`🗺️ MAP VETO — VALORANT #${matchId.toUpperCase()}`)
    .setDescription(
      `**Mapas Disponíveis:**\n${poolList}\n\n` +
      `**Mapas Banidos:**\n${bannedList}\n\n` +
      `---\n${statusText}`
    )
    .setColor(veto.step === 'FINISHED' ? '#10b981' : '#f59e0b')
    .setFooter({ text: 'Inhouse Nukenin Valorant • Veto Competitivo BO1' })
    .setTimestamp();

  const components: any[] = [];

  if (veto.step !== 'FINISHED' && veto.step !== 'SIDE_PICK' && veto.pool.length > 1) {
    const mapOptions = veto.pool.map((mapName: string) =>
      new StringSelectMenuOptionBuilder()
        .setLabel(mapName)
        .setValue(mapName)
        .setDescription(`Banir o mapa ${mapName}`)
        .setEmoji('🚫')
    );

    const banMenu = new StringSelectMenuBuilder()
      .setCustomId(`val_veto_ban_${matchId}`)
      .setPlaceholder(`🚫 Banir Mapa (Turno do Time ${veto.currentTurnTeam === 'BLUE' ? 'Azul' : 'Vermelho'})...`)
      .addOptions(mapOptions);

    components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(banMenu));
  } else if (veto.step === 'SIDE_PICK') {
    const sideMenu = new StringSelectMenuBuilder()
      .setCustomId(`val_veto_side_${matchId}`)
      .setPlaceholder('🛡️ Escolha o Lado Inicial...')
      .addOptions([
        new StringSelectMenuOptionBuilder().setLabel('Atacantes (Attack)').setValue('ATTACK').setDescription('Começar atacando na primeira metade').setEmoji('⚔️'),
        new StringSelectMenuOptionBuilder().setLabel('Defensores (Defense)').setValue('DEFENSE').setDescription('Começar defendendo na primeira metade').setEmoji('🛡️'),
      ]);

    components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(sideMenu));
  }

  return { embeds: [embed], components };
}

// =========================================================================
// FUNÇÕES AUXILIARES DA FILA LSSON (FILA, DRAFT DE CAPITÃES E RANKING)
// =========================================================================

function buildLssonQueueEmbedAndButtons() {
  const total = lssonQueue.length;
  const playerList =
    total > 0
      ? lssonQueue.map((p, i) => `\`${String(i + 1).padStart(2, '0')}.\` <@${p.userId}> (**${p.displayName}**)`).join('\n')
      : '*(Nenhum jogador na fila no momento)*';

  const embed = new EmbedBuilder()
    .setTitle(`FILA LSSON — (${total}/10 Jogadores)`)
    .setDescription(
      `*Qualquer jogador pode entrar direto clicando no botão abaixo.*\n` +
      `*Ao completar 10 jogadores, 2 capitães são sorteados e escolhem 1 jogador por vez.*\n\n` +
      `**Jogadores na Fila (${total}/10):**\n${playerList}`
    )
    .setColor('#2563eb')
    .setFooter({ text: 'Fila Lsson • Sorteio de Capitães 5v5' })
    .setTimestamp();

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('lsson_queue_enter')
      .setLabel('Entrar na Fila')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('lsson_queue_leave')
      .setLabel('Sair da Fila')
      .setStyle(ButtonStyle.Danger)
  );

  return { embeds: [embed], components: [row] };
}

async function updatePermanentLssonQueueMessage(guild: Guild) {
  try {
    if (!permanentLssonQueueChannelId || !permanentLssonQueueMessageId) {
      const sRes = await fetch(`${API_BASE_URL}/api/settings`).catch(() => null);
      if (sRes && sRes.ok) {
        const sData = await sRes.json();
        if (sData.settings?.lssonQueueChannelId && sData.settings?.lssonQueueMessageId) {
          permanentLssonQueueChannelId = sData.settings.lssonQueueChannelId;
          permanentLssonQueueMessageId = sData.settings.lssonQueueMessageId;
        }
      }
    }

    if (!permanentLssonQueueChannelId || !permanentLssonQueueMessageId) return;

    const channel = await guild.channels.fetch(permanentLssonQueueChannelId).catch(() => null);
    if (!channel || !channel.isTextBased() || !('messages' in channel)) return;

    const message = await (channel as any).messages.fetch(permanentLssonQueueMessageId).catch(() => null);
    if (!message) return;

    const payload = buildLssonQueueEmbedAndButtons();
    await message.edit(payload);
  } catch (err) {
    console.error('[Fila Lsson] Erro ao atualizar mensagem permanente da fila:', err);
  }
}

async function buildLssonRankingEmbedAndButtons() {
  const res = await fetch(`${API_BASE_URL}/api/lsson/leaderboard`);
  const data = await res.json();

  let description = 'Nenhum jogador registrado no ranking da Fila Lsson até o momento.';

  if (res.ok && Array.isArray(data.leaderboard) && data.leaderboard.length > 0) {
    const list = data.leaderboard.slice(0, 20);
    const rows = list.map((p: any, idx: number) => {
      const pos = `\`#${String(idx + 1).padStart(2, '0')}\``;
      const totalGames = p.matchesPlayed || ((p.wins || 0) + (p.losses || 0)) || 0;
      const winrate = totalGames > 0 ? Math.round(((p.wins || 0) / totalGames) * 100) : 0;
      return `${pos} **${p.displayName}** (<@${p.discordId}>)\n` +
             `> **${p.wins || 0}V** ${p.losses || 0}D • \`${winrate}%\` WR • ${totalGames} jogos`;
    });
    description = rows.join('\n\n');
  }

  const embed = new EmbedBuilder()
    .setTitle('RANKING — FILA LSSON')
    .setDescription(
      '*Classificação exclusiva deste servidor, ordenada por número de vitórias.*\n' +
      '*Atualizada automaticamente ao final de cada partida.*\n\n' +
      description
    )
    .setColor('#f59e0b')
    .setFooter({ text: 'Fila Lsson • Ranking Oficial' })
    .setTimestamp();

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('lsson_ranking_refresh')
      .setLabel('Atualizar Ranking')
      .setStyle(ButtonStyle.Primary)
  );

  return { embeds: [embed], components: [row] };
}

async function updatePermanentLssonRankingMessage(guild: Guild) {
  try {
    if (!permanentLssonRankingChannelId || !permanentLssonRankingMessageId) {
      const sRes = await fetch(`${API_BASE_URL}/api/settings`).catch(() => null);
      if (sRes && sRes.ok) {
        const sData = await sRes.json();
        if (sData.settings?.lssonRankingChannelId && sData.settings?.lssonRankingMessageId) {
          permanentLssonRankingChannelId = sData.settings.lssonRankingChannelId;
          permanentLssonRankingMessageId = sData.settings.lssonRankingMessageId;
        }
      }
    }

    if (!permanentLssonRankingChannelId || !permanentLssonRankingMessageId) return;

    const channel = await guild.channels.fetch(permanentLssonRankingChannelId).catch(() => null);
    if (!channel || !channel.isTextBased() || !('messages' in channel)) return;

    const message = await (channel as any).messages.fetch(permanentLssonRankingMessageId).catch(() => null);
    if (!message) return;

    const payload = await buildLssonRankingEmbedAndButtons();
    await message.edit(payload);
  } catch (err) {
    console.error('[Fila Lsson] Erro ao atualizar mensagem permanente do ranking:', err);
  }
}

function buildLssonDraftPayload(session: LssonDraftSession) {
  const formatTeam = (players: LssonQueuedPlayer[], captainId: string) =>
    players
      .map((p) => `${p.userId === captainId ? '[CAP] ' : ''}<@${p.userId}> (**${p.displayName}**)`)
      .join('\n');

  const teamAText = formatTeam(session.teamA, session.captainA.userId);
  const teamBText = formatTeam(session.teamB, session.captainB.userId);

  if (session.status === 'PICKING') {
    const currentCaptain = session.turn === 'A' ? session.captainA : session.captainB;
    const teamLabel = session.turn === 'A' ? 'Time 1' : 'Time 2';
    const remainingText = session.remaining
      .map((p) => `<@${p.userId}> (**${p.displayName}**)`)
      .join(' • ');

    const embed = new EmbedBuilder()
      .setTitle(`ESCOLHA DE TIMES — FILA LSSON (#${session.id})`)
      .setDescription(
        `**Vez de escolher:** <@${currentCaptain.userId}> (**${teamLabel}**)\n` +
        `*Escolha 1 jogador no menu abaixo.*\n\n` +
        `**Time 1 (${session.teamA.length}/5):**\n${teamAText}\n\n` +
        `**Time 2 (${session.teamB.length}/5):**\n${teamBText}\n\n` +
        `**Disponíveis (${session.remaining.length}):**\n${remainingText}`
      )
      .setColor(session.turn === 'A' ? '#3b82f6' : '#ef4444')
      .setFooter({ text: 'Fila Lsson • Draft alternado (1 pick por vez)' })
      .setTimestamp();

    const selectMenu = new StringSelectMenuBuilder()
      .setCustomId(`lsson_draft_pick_${session.id}`)
      .setPlaceholder(`Vez de ${currentCaptain.displayName} (${teamLabel}) escolher...`)
      .addOptions(
        session.remaining.map((p) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(p.displayName.slice(0, 100))
            .setValue(p.userId)
            .setDescription(`Escolher ${p.displayName} para o ${teamLabel}`.slice(0, 100))
        )
      );

    const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(selectMenu);
    return { embeds: [embed], components: [row] };
  }

  if (session.status === 'READY') {
    const embed = new EmbedBuilder()
      .setTitle(`PARTIDA FORMADA — FILA LSSON (#${session.id})`)
      .setDescription(
        `Os times foram definidos! Ao final da partida, um dos capitães (ou admin) deve registrar o vencedor abaixo.\n\n` +
        `**Time 1:**\n${teamAText}\n\n` +
        `**Time 2:**\n${teamBText}`
      )
      .setColor('#10b981')
      .setFooter({ text: 'Fila Lsson • Registre o resultado para atualizar o ranking' })
      .setTimestamp();

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`lsson_win_A_${session.id}`)
        .setLabel('Vitória Time 1')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`lsson_win_B_${session.id}`)
        .setLabel('Vitória Time 2')
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(`lsson_cancel_${session.id}`)
        .setLabel('Cancelar Partida')
        .setStyle(ButtonStyle.Secondary)
    );

    return { embeds: [embed], components: [row] };
  }

  if (session.status === 'FINISHED') {
    const winnerLabel = session.winner === 'A' ? 'Time 1' : 'Time 2';
    const embed = new EmbedBuilder()
      .setTitle(`PARTIDA CONCLUÍDA — FILA LSSON (#${session.id})`)
      .setDescription(
        `**Vencedor:** **${winnerLabel}**\n` +
        `*Ranking da Fila Lsson atualizado.*\n\n` +
        `**Time 1 ${session.winner === 'A' ? '(VENCEDOR)' : ''}:**\n${teamAText}\n\n` +
        `**Time 2 ${session.winner === 'B' ? '(VENCEDOR)' : ''}:**\n${teamBText}`
      )
      .setColor('#f59e0b')
      .setFooter({ text: 'Fila Lsson • Resultado registrado' })
      .setTimestamp();

    return { embeds: [embed], components: [] };
  }

  // CANCELLED
  const embed = new EmbedBuilder()
    .setTitle(`PARTIDA CANCELADA — FILA LSSON (#${session.id})`)
    .setDescription(
      `Esta partida foi cancelada e não contou para o ranking.\n\n` +
      `**Time 1:**\n${teamAText}\n\n` +
      `**Time 2:**\n${teamBText}`
    )
    .setColor('#6b7280')
    .setFooter({ text: 'Fila Lsson • Cancelada' })
    .setTimestamp();

  return { embeds: [embed], components: [] };
}

async function handleLssonButton(interaction: ButtonInteraction) {
  const customId = interaction.customId;
  const userId = interaction.user.id;

  if (customId === 'lsson_ranking_refresh') {
    await interaction.deferReply({ ephemeral: true });
    try {
      if (interaction.guild) {
        await updatePermanentLssonRankingMessage(interaction.guild);
      }
      await interaction.editReply({ content: 'Ranking da Fila Lsson atualizado.' });
    } catch (e: any) {
      await interaction.editReply({ content: `Erro ao atualizar ranking: ${e.message}` });
    }
    return;
  }

  if (customId === 'lsson_queue_leave') {
    await interaction.deferReply({ ephemeral: true });
    const idx = lssonQueue.findIndex((p) => p.userId === userId);
    if (idx !== -1) {
      lssonQueue.splice(idx, 1);
      await interaction.editReply({ content: 'Você saiu da Fila Lsson.' });
      if (interaction.guild) {
        await updatePermanentLssonQueueMessage(interaction.guild);
      }
    } else {
      await interaction.editReply({ content: 'Você não está na Fila Lsson.' });
    }
    return;
  }

  if (customId === 'lsson_queue_enter') {
    await interaction.deferReply({ ephemeral: true });

    if (lssonQueue.some((p) => p.userId === userId)) {
      await interaction.editReply({ content: 'Você já está na Fila Lsson.' });
      return;
    }

    const member = interaction.guild
      ? await interaction.guild.members.fetch(userId).catch(() => null)
      : null;
    const displayName =
      member?.displayName || interaction.user.displayName || interaction.user.username;

    lssonQueue.push({ userId, displayName });
    await interaction.editReply({
      content: `Você entrou na Fila Lsson (${lssonQueue.length}/10).`,
    });

    if (lssonQueue.length >= 10) {
      const matchPlayers = lssonQueue.splice(0, 10);
      if (interaction.guild) {
        await updatePermanentLssonQueueMessage(interaction.guild);
      }

      // Embaralha e sorteia 2 capitães
      const shuffled = [...matchPlayers];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }

      const captainA = shuffled[0];
      const captainB = shuffled[1];
      const remaining = shuffled.slice(2);
      const draftId = String(Math.floor(1000 + Math.random() * 9000));

      const session: LssonDraftSession = {
        id: draftId,
        guildId: interaction.guildId || LSSON_GUILD_ID,
        channelId: interaction.channelId,
        captainA,
        captainB,
        teamA: [captainA],
        teamB: [captainB],
        remaining,
        turn: 'A',
        status: 'PICKING',
      };

      lssonDrafts.set(draftId, session);

      const channel = interaction.channel;
      if (channel && channel.isTextBased() && 'send' in channel) {
        const payload = buildLssonDraftPayload(session);
        await (channel as any).send({
          content: `Fila Lsson fechada (10/10)! Capitães sorteados: <@${captainA.userId}> (Time 1) e <@${captainB.userId}> (Time 2).`,
          ...payload,
        });
      }
    } else if (interaction.guild) {
      await updatePermanentLssonQueueMessage(interaction.guild);
    }
    return;
  }

  // Registro de resultado ou cancelamento da partida
  if (
    customId.startsWith('lsson_win_A_') ||
    customId.startsWith('lsson_win_B_') ||
    customId.startsWith('lsson_cancel_')
  ) {
    await interaction.deferReply({ ephemeral: true });

    let action: 'WIN_A' | 'WIN_B' | 'CANCEL';
    let draftId: string;
    if (customId.startsWith('lsson_win_A_')) {
      action = 'WIN_A';
      draftId = customId.replace('lsson_win_A_', '');
    } else if (customId.startsWith('lsson_win_B_')) {
      action = 'WIN_B';
      draftId = customId.replace('lsson_win_B_', '');
    } else {
      action = 'CANCEL';
      draftId = customId.replace('lsson_cancel_', '');
    }

    const session = lssonDrafts.get(draftId);
    if (!session) {
      await interaction.editReply({ content: 'Partida não encontrada ou já encerrada.' });
      return;
    }

    if (session.status !== 'READY') {
      await interaction.editReply({ content: 'Esta partida já foi finalizada ou cancelada.' });
      return;
    }

    const isCaptain = userId === session.captainA.userId || userId === session.captainB.userId;
    const isAdmin = interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) || false;

    if (!isCaptain && !isAdmin) {
      await interaction.editReply({
        content: 'Apenas um dos capitães da partida ou um administrador pode registrar o resultado.',
      });
      return;
    }

    if (action === 'CANCEL') {
      session.status = 'CANCELLED';
      const updatedPayload = buildLssonDraftPayload(session);
      await interaction.message.edit(updatedPayload);
      lssonDrafts.delete(draftId);
      await interaction.editReply({ content: `Partida #${draftId} cancelada.` });
      return;
    }

    const winnerSide: 'A' | 'B' = action === 'WIN_A' ? 'A' : 'B';
    const winners = (winnerSide === 'A' ? session.teamA : session.teamB).map((p) => ({
      discordId: p.userId,
      displayName: p.displayName,
    }));
    const losers = (winnerSide === 'A' ? session.teamB : session.teamA).map((p) => ({
      discordId: p.userId,
      displayName: p.displayName,
    }));

    try {
      const res = await fetch(`${API_BASE_URL}/api/lsson/matches/report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ winners, losers }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        await interaction.editReply({ content: `Erro ao salvar resultado: ${errData.message || res.status}` });
        return;
      }

      session.status = 'FINISHED';
      session.winner = winnerSide;
      const updatedPayload = buildLssonDraftPayload(session);
      await interaction.message.edit(updatedPayload);
      lssonDrafts.delete(draftId);

      if (interaction.guild) {
        await updatePermanentLssonRankingMessage(interaction.guild);
      }

      await interaction.editReply({
        content: `Vitória do **${winnerSide === 'A' ? 'Time 1' : 'Time 2'}** registrada! Ranking atualizado.`,
      });
    } catch (e: any) {
      await interaction.editReply({ content: `Falha ao registrar resultado: ${e.message}` });
    }
  }
}

async function handleLssonDraftPick(interaction: any) {
  const draftId = interaction.customId.replace('lsson_draft_pick_', '');
  const pickedUserId = interaction.values[0];
  const userId = interaction.user.id;

  const session = lssonDrafts.get(draftId);
  if (!session || session.status !== 'PICKING') {
    await interaction.reply({ content: 'Este draft não está mais ativo.', ephemeral: true });
    return;
  }

  const expectedCaptain = session.turn === 'A' ? session.captainA : session.captainB;
  if (userId !== expectedCaptain.userId) {
    await interaction.reply({
      content: `Aguarde sua vez. Agora é o turno do capitão <@${expectedCaptain.userId}>.`,
      ephemeral: true,
    });
    return;
  }

  const pickIdx = session.remaining.findIndex((p) => p.userId === pickedUserId);
  if (pickIdx === -1) {
    await interaction.reply({ content: 'Este jogador já foi escolhido.', ephemeral: true });
    return;
  }

  const [pickedPlayer] = session.remaining.splice(pickIdx, 1);

  if (session.turn === 'A') {
    session.teamA.push(pickedPlayer);
    session.turn = 'B';
  } else {
    session.teamB.push(pickedPlayer);
    session.turn = 'A';
  }

  // Se sobrou apenas 1 jogador, coloca automaticamente no time da vez para fechar 5v5
  if (session.remaining.length === 1) {
    const [lastPlayer] = session.remaining.splice(0, 1);
    if (session.turn === 'A') {
      session.teamA.push(lastPlayer);
    } else {
      session.teamB.push(lastPlayer);
    }
    session.status = 'READY';
  } else if (session.remaining.length === 0) {
    session.status = 'READY';
  }

  const updatedPayload = buildLssonDraftPayload(session);
  await interaction.update(updatedPayload);
}

client.on('shardError', (err) => {
  console.error('[Discord Bot] Shard error:', err);
});

client.on('warn', (info) => {
  console.warn('[Discord Bot] Warn:', info);
});

if (process.env.DISCORD_BOT_TOKEN) {
  console.log('[Discord Bot] Iniciando login no Discord Gateway...');
  client.login(process.env.DISCORD_BOT_TOKEN).catch((err) => {
    console.error('[Discord Bot] Falha no client.login:', err);
  });
} else {
  console.log('[Discord Bot] DISCORD_BOT_TOKEN não informado no ambiente. Configure para conectar ao Discord.');
}
