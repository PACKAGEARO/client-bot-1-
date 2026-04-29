require("dotenv").config();

const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  MessageFlags,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} = require("discord.js");
const fs = require("node:fs");
const path = require("node:path");
const RSSParser = require("rss-parser");

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

process.on("unhandledRejection", (error) => {
  console.error("Unhandled promise rejection:", error);
});

process.on("uncaughtException", (error) => {
  console.error("Uncaught exception:", error);
});

const parser = new RSSParser();
const prefix = process.env.COMMAND_PREFIX || "!";
const anydeskCooldowns = new Map();
const processedMessageIds = new Set();
const processedInteractionIds = new Set();
const paymentLinks = {
  stripe: "https://buy.stripe.com/dRm6oI61Q3LW33Y0vE43S02",
  paypal: "https://paypal.me/4a2h",
};
const windowsDownloadUrl = "https://drive.google.com/file/d/1pqFV4oMEzUf0zPBvkcETK-htD_Hxzy3O/view?usp=sharing";
const ticketPanelImageUrl =
  "https://cdn.discordapp.com/attachments/1498636950209560696/1498676904566460598/D.png.png?ex=69f20722&is=69f0b5a2&hm=24c23b108e9673a25e5ddd7a68ffef1289efab9feb81e13bfb009c05bc52ccfe&";
const dataDir = path.join(process.cwd(), "data");
const storePath = path.join(dataDir, "store.json");
const lockPath = path.join(dataDir, "bot.lock");

const defaults = {
  roles: {
    verified: "Verified Member",
    ticketStaff: "Ticket Staff",
    customer: "Customer",
  },
  channels: {
    welcome: "welcome",
    leave: "leave",
    ticketPanel: "create-ticket",
    transcripts: "ticket-transcripts",
    social: "social-announcements",
  },
  categories: {
    information: "INFORMATION",
    tickets: "ticket",
    escalations: "Ready for Tweak",
    staff: "STAFF",
  },
};

function acquireInstanceLock() {
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

  if (fs.existsSync(lockPath)) {
    const existingPid = Number(fs.readFileSync(lockPath, "utf8"));
    if (existingPid && existingPid !== process.pid) {
      try {
        process.kill(existingPid, 0);
        console.error(`Bot already appears to be running with PID ${existingPid}. Stop it before starting another copy.`);
        process.exit(1);
      } catch {
        fs.rmSync(lockPath, { force: true });
      }
    }
  }

  fs.writeFileSync(lockPath, String(process.pid), { flag: "wx" });

  const release = () => {
    try {
      if (fs.existsSync(lockPath) && fs.readFileSync(lockPath, "utf8") === String(process.pid)) {
        fs.rmSync(lockPath, { force: true });
      }
    } catch {
      // Nothing useful to do while the process is exiting.
    }
  };

  process.once("exit", release);
  process.once("SIGINT", () => {
    release();
    process.exit(0);
  });
  process.once("SIGTERM", () => {
    release();
    process.exit(0);
  });
}

acquireInstanceLock();

function loadStore() {
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  if (!fs.existsSync(storePath)) return { guilds: {}, socials: {} };

  try {
    return JSON.parse(fs.readFileSync(storePath, "utf8"));
  } catch (error) {
    console.error("Could not read data/store.json:", error);
    return { guilds: {}, socials: {} };
  }
}

let store = loadStore();

function saveStore() {
  fs.writeFileSync(storePath, JSON.stringify(store, null, 2));
}

function getGuildStore(guildId) {
  if (!store.guilds[guildId]) {
    store.guilds[guildId] = {
      roles: {},
      channels: {},
      categories: {},
      tickets: {},
    };
  }
  return store.guilds[guildId];
}

function normalizeName(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function isTicketChannel(channel, guildData) {
  return Boolean(guildData.tickets?.[channel.id]);
}

function canManageGuild(member) {
  return member.permissions.has(PermissionFlagsBits.ManageGuild);
}

function canManageTicket(member, guildData) {
  const staffRoleId = guildData.roles.ticketStaff;
  return (
    member.permissions.has(PermissionFlagsBits.ManageChannels) ||
    (staffRoleId && member.roles.cache.has(staffRoleId))
  );
}

function pickMentionedChannel(message, args) {
  const mentioned = message.mentions.channels.first();
  if (mentioned) return mentioned;

  const rawId = args.find((arg) => /^\d{17,20}$/.test(arg));
  if (rawId) return message.guild.channels.cache.get(rawId);

  return message.channel;
}

function pickMentionedRole(message, args) {
  const mentioned = message.mentions.roles.first();
  if (mentioned) return mentioned;

  const rawId = args.find((arg) => /^\d{17,20}$/.test(arg));
  if (rawId) return message.guild.roles.cache.get(rawId);

  return null;
}

function pickMentionedUser(message, args) {
  const mentioned = message.mentions.users.first();
  if (mentioned) return mentioned;

  const rawId = args.find((arg) => /^\d{17,20}$/.test(arg));
  if (rawId) return message.client.users.cache.get(rawId);

  return null;
}

function pickCustomEmoji(message, args) {
  const text = args.join(" ");
  const mention = text.match(/<a?:([a-zA-Z0-9_]+):(\d{17,20})>/);
  if (mention) return message.guild.emojis.cache.get(mention[2]) || { id: mention[2], name: mention[1] };

  const rawId = args.find((arg) => /^\d{17,20}$/.test(arg));
  if (rawId) return message.guild.emojis.cache.get(rawId) || { id: rawId };

  return null;
}

function resolveCustomEmoji(guild, guildData, kind) {
  const linkedId = guildData.emojis?.[kind] || process.env[`${kind.toUpperCase()}_EMOJI_ID`];
  if (linkedId) {
    const emoji = guild.emojis.cache.get(linkedId);
    if (emoji) return { id: emoji.id, name: emoji.name, animated: emoji.animated };
    return { id: linkedId };
  }

  const names = kind === "paypal" ? ["paypal", "pay_pal", "pp"] : ["stripe"];
  const emoji = guild.emojis.cache.find((candidate) => {
    const name = candidate.name.toLowerCase();
    return names.some((target) => name === target || name.includes(target));
  });

  return emoji ? { id: emoji.id, name: emoji.name, animated: emoji.animated } : null;
}

function applyEmoji(button, emoji) {
  if (emoji) button.setEmoji(emoji);
  return button;
}

function formatOwnerTarget(guildData) {
  const target = guildData.ownerTarget;
  if (!target) return null;
  return target.type === "role" ? `<@&${target.id}>` : `<@${target.id}>`;
}

function rememberId(set, id, maxSize = 1000) {
  if (set.has(id)) return false;
  set.add(id);
  if (set.size > maxSize) {
    const oldest = set.values().next().value;
    if (oldest) set.delete(oldest);
  }
  return true;
}

function deleteCommandMessage(message) {
  if (!message.deletable) return;
  message.delete().catch(() => null);
}

async function respondToCommand(message, contentOrOptions) {
  if (message.deleted) return message.channel.send(contentOrOptions);

  try {
    return await message.reply(contentOrOptions);
  } catch (error) {
    if (error?.code === 50035 || error?.code === 10008) {
      return message.channel.send(contentOrOptions);
    }
    throw error;
  }
}

function ticketTypeLabel(type) {
  if (type === "pro") return "Pro Tier";
  return "Core Tier";
}

function isOpenEscalationTicket(ticket) {
  return ticket?.section === "owner-escalation" && !ticket.closed && !ticket.deletedAt;
}

function markTicketMissing(guildData, channelId) {
  if (!guildData.tickets?.[channelId]) return;
  guildData.tickets[channelId].closed = true;
  guildData.tickets[channelId].deletedAt = guildData.tickets[channelId].deletedAt || Date.now();
  guildData.tickets[channelId].deletedBy = guildData.tickets[channelId].deletedBy || "manual-channel-delete";
}

function markMissingTicketChannels(guild, guildData) {
  let changed = false;
  for (const [channelId, ticket] of Object.entries(guildData.tickets || {})) {
    if (!ticket.closed && !guild.channels.cache.has(channelId)) {
      markTicketMissing(guildData, channelId);
      changed = true;
    }
  }
  if (changed) saveStore();
}

function normalizeTicketType(value) {
  const normalized = String(value || "").toLowerCase();
  if (normalized === "pro" || normalized === "pro-tier" || normalized === "pro-plan") return "pro";
  return "core";
}

function buildBasicEmbed(title, description, color = 0xffffff) {
  return new EmbedBuilder()
    .setTitle(title)
    .setDescription(description)
    .setColor(0xffffff)
    .setTimestamp();
}

async function findOrCreateRole(guild, name, options = {}) {
  const existing = guild.roles.cache.find((role) => role.name.toLowerCase() === name.toLowerCase());
  if (existing) return existing;

  return guild.roles.create({
    name,
    color: options.color ?? null,
    hoist: options.hoist ?? false,
    mentionable: options.mentionable ?? false,
    permissions: options.permissions ?? [],
    reason: "Bot setup role creation",
  });
}

async function findOrCreateCategory(guild, name, overwrites = []) {
  const existing = guild.channels.cache.find(
    (channel) => channel.type === ChannelType.GuildCategory && channel.name.toLowerCase() === name.toLowerCase(),
  );
  if (existing) {
    await existing.permissionOverwrites.set(overwrites, "Bot setup permission refresh");
    return existing;
  }

  return guild.channels.create({
    name,
    type: ChannelType.GuildCategory,
    permissionOverwrites: overwrites,
    reason: "Bot setup category creation",
  });
}

async function findOrCreateTextChannel(guild, name, parent, overwrites = []) {
  const existing = guild.channels.cache.find(
    (channel) => channel.type === ChannelType.GuildText && channel.name.toLowerCase() === name.toLowerCase(),
  );
  if (existing) {
    const edits = {};
    if (parent && existing.parentId !== parent.id) edits.parent = parent.id;
    if (Object.keys(edits).length) await existing.edit(edits);
    await existing.permissionOverwrites.set(overwrites, "Bot setup permission refresh");
    return existing;
  }

  return guild.channels.create({
    name,
    type: ChannelType.GuildText,
    parent: parent?.id,
    permissionOverwrites: overwrites,
    reason: "Bot setup channel creation",
  });
}

async function ensureGuildSetup(guild) {
  const guildData = getGuildStore(guild.id);

  const verifiedRole = await findOrCreateRole(guild, defaults.roles.verified, { color: 0x24c46b });
  const ticketStaffRole = await findOrCreateRole(guild, defaults.roles.ticketStaff, {
    color: 0x2f80ed,
    hoist: true,
    mentionable: true,
  });
  const customerRole = await findOrCreateRole(guild, defaults.roles.customer, { color: 0xf2c94c });

  await guild.roles
    .setPositions([
      { role: verifiedRole.id, position: 1 },
      { role: customerRole.id, position: 2 },
      { role: ticketStaffRole.id, position: 3 },
    ])
    .catch((error) => {
      console.error("Could not sort bot-created roles. Move the bot role higher if needed:", error.message);
    });

  guildData.roles = {
    verified: verifiedRole.id,
    ticketStaff: ticketStaffRole.id,
    customer: customerRole.id,
  };

  const everyoneId = guild.roles.everyone.id;
  const information = await findOrCreateCategory(guild, defaults.categories.information, [
    {
      id: everyoneId,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
      deny: [PermissionFlagsBits.SendMessages],
    },
  ]);
  const ticketCategoryPermissions = [
    {
      id: everyoneId,
      deny: [PermissionFlagsBits.ViewChannel],
    },
    {
      id: ticketStaffRole.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageMessages,
      ],
    },
  ];
  let tickets = guildData.categories.tickets ? guild.channels.cache.get(guildData.categories.tickets) : null;
  if (!tickets || tickets.type !== ChannelType.GuildCategory) {
    tickets = await findOrCreateCategory(guild, defaults.categories.tickets, ticketCategoryPermissions);
  } else {
    await tickets.permissionOverwrites.set(ticketCategoryPermissions, "Bot setup permission refresh");
    if (tickets.name !== defaults.categories.tickets) {
      await tickets.edit({ name: defaults.categories.tickets }, "Rename ticket category to ticket");
    }
  }
  const escalationCategoryPermissions = [
    {
      id: everyoneId,
      deny: [PermissionFlagsBits.ViewChannel],
    },
    {
      id: ticketStaffRole.id,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory],
    },
  ];
  let escalations = guildData.categories.escalations ? guild.channels.cache.get(guildData.categories.escalations) : null;
  if (!escalations || escalations.type !== ChannelType.GuildCategory) {
    escalations = await findOrCreateCategory(guild, defaults.categories.escalations, escalationCategoryPermissions);
  } else {
    await escalations.permissionOverwrites.set(escalationCategoryPermissions, "Bot setup permission refresh");
    if (escalations.name !== defaults.categories.escalations) {
      await escalations.edit({ name: defaults.categories.escalations }, "Rename escalation category");
    }
  }
  const staff = await findOrCreateCategory(guild, defaults.categories.staff, [
    {
      id: everyoneId,
      deny: [PermissionFlagsBits.ViewChannel],
    },
    {
      id: ticketStaffRole.id,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory],
    },
  ]);

  guildData.categories = {
    information: information.id,
    tickets: tickets.id,
    escalations: escalations.id,
    staff: staff.id,
  };

  const publicReadOnly = [
    {
      id: everyoneId,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
      deny: [PermissionFlagsBits.SendMessages],
    },
  ];
  const panelPermissions = [
    {
      id: everyoneId,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
      deny: [PermissionFlagsBits.SendMessages],
    },
    {
      id: ticketStaffRole.id,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory],
    },
  ];
  const transcriptPermissions = [
    {
      id: everyoneId,
      deny: [PermissionFlagsBits.ViewChannel],
    },
    {
      id: ticketStaffRole.id,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory],
    },
  ];

  const welcome = await findOrCreateTextChannel(guild, defaults.channels.welcome, information, publicReadOnly);
  const leave = await findOrCreateTextChannel(guild, defaults.channels.leave, information, publicReadOnly);
  const social = await findOrCreateTextChannel(guild, defaults.channels.social, information, publicReadOnly);
  const ticketPanel = await findOrCreateTextChannel(guild, defaults.channels.ticketPanel, information, panelPermissions);
  const transcripts = await findOrCreateTextChannel(guild, defaults.channels.transcripts, staff, transcriptPermissions);

  guildData.channels = {
    welcome: welcome.id,
    leave: leave.id,
    social: process.env.SOCIAL_ANNOUNCE_CHANNEL_ID || social.id,
    ticketPanel: ticketPanel.id,
    transcripts: transcripts.id,
  };

  saveStore();
  return guildData;
}

async function ensureTicketInfra(guild) {
  const guildData = getGuildStore(guild.id);

  let ticketStaffRole = guildData.roles.ticketStaff ? guild.roles.cache.get(guildData.roles.ticketStaff) : null;
  if (!ticketStaffRole) {
    ticketStaffRole = await findOrCreateRole(guild, defaults.roles.ticketStaff, {
      color: 0x2f80ed,
      hoist: true,
      mentionable: true,
    });
    guildData.roles.ticketStaff = ticketStaffRole.id;
  }

  const everyoneId = guild.roles.everyone.id;
  let tickets = guildData.categories.tickets ? guild.channels.cache.get(guildData.categories.tickets) : null;
  if (!tickets || tickets.type !== ChannelType.GuildCategory) {
    tickets = await findOrCreateCategory(guild, defaults.categories.tickets, [
      {
        id: everyoneId,
        deny: [PermissionFlagsBits.ViewChannel],
      },
      {
        id: ticketStaffRole.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageMessages,
        ],
      },
    ]);
    guildData.categories.tickets = tickets.id;
  }
  if (tickets.name !== defaults.categories.tickets) {
    await tickets.edit({ name: defaults.categories.tickets }, "Rename ticket category to ticket");
  }

  let escalations = guildData.categories.escalations ? guild.channels.cache.get(guildData.categories.escalations) : null;
  if (!escalations || escalations.type !== ChannelType.GuildCategory) {
    escalations = await findOrCreateCategory(guild, defaults.categories.escalations, [
      {
        id: everyoneId,
        deny: [PermissionFlagsBits.ViewChannel],
      },
      {
        id: ticketStaffRole.id,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory],
      },
    ]);
    guildData.categories.escalations = escalations.id;
  }
  if (escalations.name !== defaults.categories.escalations) {
    await escalations.edit({ name: defaults.categories.escalations }, "Rename escalation category");
  }

  let staff = guildData.categories.staff ? guild.channels.cache.get(guildData.categories.staff) : null;
  if (!staff || staff.type !== ChannelType.GuildCategory) {
    staff = await findOrCreateCategory(guild, defaults.categories.staff, [
      {
        id: everyoneId,
        deny: [PermissionFlagsBits.ViewChannel],
      },
      {
        id: ticketStaffRole.id,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory],
      },
    ]);
    guildData.categories.staff = staff.id;
  }

  const transcriptPermissions = [
    {
      id: everyoneId,
      deny: [PermissionFlagsBits.ViewChannel],
    },
    {
      id: ticketStaffRole.id,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory],
    },
  ];

  let transcripts = guildData.channels.transcripts ? guild.channels.cache.get(guildData.channels.transcripts) : null;
  if (!transcripts || transcripts.type !== ChannelType.GuildText) {
    transcripts = await findOrCreateTextChannel(guild, defaults.channels.transcripts, staff, transcriptPermissions);
    guildData.channels.transcripts = transcripts.id;
  }

  saveStore();
  return guildData;
}

function ticketPanelComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId("ticket:type")
        .setPlaceholder("Select Ticket Type:")
        .addOptions(
          new StringSelectMenuOptionBuilder()
            .setLabel("⚔️ Core Tier")
            .setDescription("Open a Core Plan ticket.")
            .setValue("core"),
          new StringSelectMenuOptionBuilder()
            .setLabel("⚔️ Pro Tier")
            .setDescription("Open a Pro Plan ticket.")
            .setValue("pro"),
        ),
    ),
  ];
}

function ticketActionComponents(guild, guildData) {
  const stripeEmoji = resolveCustomEmoji(guild, guildData, "stripe");
  const paypalEmoji = resolveCustomEmoji(guild, guildData, "paypal");
  const row = new ActionRowBuilder().addComponents(
    applyEmoji(
      new ButtonBuilder()
        .setLabel("Stripe")
        .setStyle(ButtonStyle.Link)
        .setURL(paymentLinks.stripe),
      stripeEmoji,
    ),
    applyEmoji(
      new ButtonBuilder()
        .setLabel("PayPal")
        .setStyle(ButtonStyle.Link)
        .setURL(paymentLinks.paypal),
      paypalEmoji,
    ),
    new ButtonBuilder()
      .setCustomId("ticket:delete")
      .setLabel("Delete")
      .setStyle(ButtonStyle.Danger),
  );

  return [row];
}

async function sendTicketPanel(channel) {
  const embed = new EmbedBuilder()
    .setTitle("Dash Tickets")
    .setDescription(
      [
        "**Instant 24/7 Support**",
        "",
        "To help us serve you better, please select the appropriate ticket type below. Our team handles tickets alongside other commitments, so kindly allow some time for a response.",
        "",
        "Select your ticket type below:",
      ].join("\n"),
    )
    .setThumbnail(ticketPanelImageUrl)
    .setColor(0xffffff);

  return channel.send({ embeds: [embed], components: ticketPanelComponents() });
}

async function createTicketChannel(guild, user, section) {
  const guildData = await ensureTicketInfra(guild);
  markMissingTicketChannels(guild, guildData);
  const staffRoleId = guildData.roles.ticketStaff;
  const categoryId = guildData.categories.tickets;
  const sectionName = normalizeTicketType(section);
  const sectionLabel = ticketTypeLabel(sectionName);
  const existing = Object.entries(guildData.tickets || {}).find(
    ([channelId, ticket]) =>
      ticket.ownerId === user.id && !ticket.closed && !ticket.parentTicketId && guild.channels.cache.has(channelId),
  );

  if (existing) {
    return { existingChannelId: existing[0] };
  }

  const safeUser = normalizeName(user.username).slice(0, 16) || "user";
  const channel = await guild.channels.create({
    name: `pending-${safeUser}`,
    type: ChannelType.GuildText,
    parent: categoryId,
    topic: `Ticket owner: ${user.id} | Ticket type: ${sectionLabel}`,
    permissionOverwrites: [
      {
        id: guild.roles.everyone.id,
        deny: [PermissionFlagsBits.ViewChannel],
      },
      {
        id: user.id,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory],
      },
      {
        id: staffRoleId,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageMessages,
        ],
      },
    ],
    reason: `Ticket created by ${user.tag}`,
  });

  guildData.tickets[channel.id] = {
    ownerId: user.id,
    section: sectionName,
    createdAt: Date.now(),
    closed: false,
  };
  saveStore();

  const planSummary =
    sectionName === "pro" ? "Pro plan: complex performance tweaks." : "Core plan: basic performance tweaks.";
  const embed = buildBasicEmbed(
    `${sectionLabel} Ticket`,
    [
      `You are paying for **performance tweaks**.`,
      planSummary,
      "",
      `<@${user.id}> opened this ticket. A staff member will help you soon.`,
      "",
      `Use \`${prefix}escalate\` if this needs owner attention.`,
    ].join("\n"),
  );

  await channel.send({
    content: `<@${user.id}> <@&${staffRoleId}>`,
    embeds: [embed],
    components: ticketActionComponents(guild, guildData),
  });

  return { channel };
}

async function createTicket(interaction, section) {
  const result = await createTicketChannel(interaction.guild, interaction.user, section);
  if (result.existingChannelId) {
    await interaction.reply({
      content: `You already have an open ticket: <#${result.existingChannelId}>`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.reply({ content: `Created your ticket: ${result.channel}`, flags: MessageFlags.Ephemeral });
}

async function createTicketFromMessage(message, section) {
  const result = await createTicketChannel(message.guild, message.author, section);
  if (result.existingChannelId) {
    await respondToCommand(message, `You already have an open ticket: <#${result.existingChannelId}>`);
    return;
  }

  await respondToCommand(message, `Created your ticket: ${result.channel}`);
}

async function collectTranscript(channel) {
  const messages = [];
  let before;

  while (true) {
    const batch = await channel.messages.fetch({ limit: 100, before });
    if (!batch.size) break;

    messages.push(...batch.values());
    before = batch.last().id;
    if (messages.length >= 1000) break;
  }

  const ordered = messages.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  const lines = [
    `Transcript for #${channel.name}`,
    `Channel ID: ${channel.id}`,
    `Created: ${new Date().toISOString()}`,
    "",
  ];

  for (const message of ordered) {
    const attachments = [...message.attachments.values()].map((attachment) => attachment.url).join(", ");
    const content = message.content || "[embed/component/system message]";
    lines.push(`[${message.createdAt.toISOString()}] ${message.author.tag}: ${content}`);
    if (attachments) lines.push(`  Attachments: ${attachments}`);
  }

  return Buffer.from(lines.join("\n"), "utf8");
}

async function sendTranscript(channel, guildData, reason = "Transcript") {
  guildData = await ensureTicketInfra(channel.guild);
  const transcriptChannel = await channel.guild.channels.fetch(guildData.channels.transcripts).catch(() => null);
  if (!transcriptChannel) return null;

  const buffer = await collectTranscript(channel);
  const filename = `${channel.name}-${Date.now()}-transcript.txt`;
  const attachment = new AttachmentBuilder(buffer, { name: filename });
  const ticket = guildData.tickets[channel.id];

  await transcriptChannel.send({
    embeds: [
      buildBasicEmbed(
        reason,
        `Ticket: #${channel.name}\nOwner: ${ticket?.ownerId ? `<@${ticket.ownerId}>` : "Unknown"}\nSection: ${ticket?.section || "Unknown"}`,
        0x2f80ed,
      ),
    ],
    files: [attachment],
  });

  return filename;
}

async function closeTicket(channel, guildData, closedBy) {
  const ticket = guildData.tickets[channel.id];
  if (!ticket || ticket.closed) return;

  ticket.closed = true;
  ticket.closedAt = Date.now();
  ticket.closedBy = closedBy.id;
  saveStore();

  await channel.permissionOverwrites.edit(ticket.ownerId, {
    SendMessages: false,
    ViewChannel: true,
    ReadMessageHistory: true,
  });
  await sendTranscript(channel, guildData, `Ticket closed by ${closedBy.tag}`);
  await channel.send({
    embeds: [buildBasicEmbed("Ticket Closed", `Closed by <@${closedBy.id}>. A transcript was saved.`, 0xf2c94c)],
    components: ticketActionComponents(channel.guild, guildData),
  });
}

async function reopenTicket(channel, guildData, reopenedBy) {
  const ticket = guildData.tickets[channel.id];
  if (!ticket || !ticket.closed) return;

  ticket.closed = false;
  ticket.reopenedAt = Date.now();
  ticket.reopenedBy = reopenedBy.id;
  saveStore();

  await channel.permissionOverwrites.edit(ticket.ownerId, {
    SendMessages: true,
    ViewChannel: true,
    ReadMessageHistory: true,
  });
  await channel.send({
    embeds: [buildBasicEmbed("Ticket Reopened", `Reopened by <@${reopenedBy.id}>.`, 0x24c46b)],
    components: ticketActionComponents(channel.guild, guildData),
  });
}

async function deleteTicket(channel, guildData, deletedBy) {
  if (guildData.tickets[channel.id]) {
    await sendTranscript(channel, guildData, `Ticket deleted by ${deletedBy.tag}`);
    guildData.tickets[channel.id].closed = true;
    guildData.tickets[channel.id].deletedAt = Date.now();
    guildData.tickets[channel.id].deletedBy = deletedBy.id;
    saveStore();
  }

  await channel.delete(`Ticket deleted by ${deletedBy.tag}`).catch(() => null);
}

async function markTicketReady(channel, guildData, markedBy) {
  const ticket = guildData.tickets[channel.id];
  if (!ticket) return false;

  ticket.readyAt = Date.now();
  ticket.readyBy = markedBy.id;
  saveStore();

  await channel.edit({ name: "ready-for-tweak" }, `Ticket marked ready by ${markedBy.tag}`);
  await channel.send({
    embeds: [buildBasicEmbed("Ready For Tweak", `Marked ready by <@${markedBy.id}>.`, 0x24c46b)],
  });
  return true;
}

async function sendAnydesk(message) {
  const cooldownKey = `${message.guild.id}:${message.channel.id}:${message.author.id}`;
  const lastSentAt = anydeskCooldowns.get(cooldownKey) || 0;
  if (Date.now() - lastSentAt < 15_000) return;

  anydeskCooldowns.set(cooldownKey, Date.now());
  if (anydeskCooldowns.size > 500) {
    for (const [key, sentAt] of anydeskCooldowns) {
      if (Date.now() - sentAt > 15_000) anydeskCooldowns.delete(key);
    }
  }

  const filePath = process.env.ANYDESK_FILE || "AnyDesk.exe";
  if (!filePath || !fs.existsSync(filePath)) {
    await message.channel.send("AnyDesk installer file is not configured.");
    return;
  }

  await message.channel.send({ files: [new AttachmentBuilder(filePath)] });
}

async function sendAnydeskConsent(message) {
  const embed = new EmbedBuilder()
    .setTitle("Questions Asked: How We Do The Tweaks")
    .setColor(0xef4444)
    .setDescription(
      [
        "I will be using AnyDesk, a reputable remote desktop software application, to access your computer in order to perform system tweaks and optimization tasks.",
        "",
        "AnyDesk is a trusted solution used worldwide by IT professionals and businesses for secure remote assistance. The software establishes a direct connection between devices using unique session codes, ensuring that only authorized users can access your computer.",
      ].join("\n"),
    )
    .addFields({
      name: "Security Features Of AnyDesk",
      value: [
        "**Encrypted Connections:** All remote sessions are protected using industry-standard encryption (TLS 1.2 and RSA 2048), which safeguards data transmitted between devices.",
        "",
        "**User Consent:** A remote session can only begin once you explicitly accept the connection request. No access is possible without your approval.",
        "",
        "**Permission Controls:** During the remote session, you maintain control over permission settings, such as keyboard and mouse input, file transfer, and clipboard access.",
        "",
        "**Session Transparency:** AnyDesk displays session status and provides options to pause or terminate the connection at any time.",
      ].join("\n"),
    })
    .setFooter({
      text: "By using AnyDesk, you can feel confident that your privacy and security are protected while I assist you with optimizing your PC.",
    })
    .setTimestamp();

  await message.channel.send({ embeds: [embed] });
}

async function sendWindowsLink(message) {
  await message.channel.send({
    embeds: [
      new EmbedBuilder()
        .setTitle("Windows Download")
        .setDescription(`[Windows Install](${windowsDownloadUrl})`)
        .setColor(0xffffff)
        .setTimestamp(),
    ],
  });
}

async function handleOwnerEscalate(message, args) {
  const guildData = await ensureTicketInfra(message.guild);
  markMissingTicketChannels(message.guild, guildData);
  if (!isTicketChannel(message.channel, guildData)) {
    await respondToCommand(message, "Use this command inside a ticket channel.");
    return;
  }

  const ownerMention = formatOwnerTarget(guildData);
  if (!ownerMention || !guildData.ownerTarget?.id) {
    await respondToCommand(message, `Owner escalation is not linked yet. Run \`${prefix}link owner @Role\` or \`${prefix}link owner @User\`.`);
    return;
  }

  const ticket = guildData.tickets[message.channel.id];
  const staffRoleId = guildData.roles.ticketStaff;
  const safeUser = normalizeName(message.author.username).slice(0, 16) || "user";
  const reason = args.join(" ").trim() || "No reason provided.";
  const openEscalations = Object.entries(guildData.tickets || {}).filter(
    ([channelId, storedTicket]) => isOpenEscalationTicket(storedTicket) && message.guild.channels.cache.has(channelId),
  );
  if (openEscalations.length >= 2) {
    await respondToCommand(message, "only 2 escalate channels open at a time");
    return;
  }

  const overwrites = [
    {
      id: message.guild.roles.everyone.id,
      deny: [PermissionFlagsBits.ViewChannel],
    },
    {
      id: ticket.ownerId,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory],
    },
    {
      id: guildData.ownerTarget.id,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory],
    },
  ];

  if (staffRoleId) {
    overwrites.push({
      id: staffRoleId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageMessages,
      ],
    });
  }

  const channel = await message.guild.channels.create({
    name: `owner-${safeUser}`,
    type: ChannelType.GuildText,
    parent: guildData.categories.escalations,
    topic: `Owner escalation for ticket ${message.channel.id} | Ticket owner: ${ticket.ownerId}`,
    permissionOverwrites: overwrites,
    reason: `Owner escalation created from ${message.channel.name}`,
  });

  guildData.tickets[channel.id] = {
    ownerId: ticket.ownerId,
    section: "owner-escalation",
    parentTicketId: message.channel.id,
    createdAt: Date.now(),
    closed: false,
  };
  saveStore();

  await channel.send({
    content: `${ownerMention} <@${ticket.ownerId}>`,
    embeds: [
      buildBasicEmbed(
        "Owner Escalation",
        `Created from ${message.channel} by <@${message.author.id}>.\nReason: ${reason}`,
        0xef4444,
      ),
    ],
    components: ticketActionComponents(message.guild, guildData),
  });

  await respondToCommand(message, `Owner escalation channel created: ${channel}`);
}

async function sendHelpMessage(message) {
  const guildData = getGuildStore(message.guild.id);
  const isStaff = canManageTicket(message.member, guildData);

  const embed = buildBasicEmbed(
    "Need Help?",
    `Create a ticket so staff can help you.\n\nMember commands:\n\`${prefix}ticketpanel\` - Show the Core/Pro ticket selector.\n\`${prefix}core\` - Open a Core Tier ticket.\n\`${prefix}pro\` - Open a Pro Tier ticket.\n\`${prefix}ticket core\` - Open a Core Tier ticket.\n\`${prefix}anydesk\` - Get the AnyDesk download.\n\`${prefix}escalate [reason]\` - Create an owner escalation channel inside your ticket.`,
  );

  if (isStaff) {
    embed.addFields({
      name: "Staff Commands",
      value: [
        `\`${prefix}close\` - Close the current ticket and save a transcript.`,
        `\`${prefix}done\` - Rename the ticket to ready-for-tweak.`,
        `\`${prefix}transcript\` - Save a transcript without closing.`,
        `\`${prefix}delete\` - Save a transcript and delete the ticket.`,
        `\`${prefix}ticketsetup\` - Create the ticket category and transcript channel.`,
        `\`${prefix}ticketpanel\` - Post the Core/Pro ticket selector.`,
        `\`${prefix}escalate [reason]\` - Create an owner escalation channel.`,
        `\`${prefix}link owner @Role\` - Set the owner escalation target.`,
        `\`${prefix}setup\` - Create or refresh roles, channels, and permissions.`,
        `\`${prefix}staffhelp\` - Show staff help only.`,
      ].join("\n"),
    });
  }

  await message.channel.send({ embeds: [embed] });
}

async function sendStaffHelpMessage(message) {
  const guildData = getGuildStore(message.guild.id);
  if (!canManageTicket(message.member, guildData)) {
    await respondToCommand(message, "Only ticket staff can use staff help.");
    return;
  }

  const transcriptChannel = guildData.channels.transcripts ? `<#${guildData.channels.transcripts}>` : "the transcript channel";
  const panelChannel = guildData.channels.ticketPanel ? `<#${guildData.channels.ticketPanel}>` : "the ticket panel channel";

  await message.channel.send({
    embeds: [
      buildBasicEmbed(
        "Staff Help",
        [
          `Ticket panel: ${panelChannel}`,
          `Transcripts: ${transcriptChannel}`,
          "",
          `\`${prefix}close\` - Close the ticket and auto-save a transcript.`,
          `\`${prefix}done\` - Rename the ticket to ready-for-tweak.`,
          `\`${prefix}transcript\` - Save a transcript while keeping the ticket open.`,
          `\`${prefix}delete\` - Auto-save transcript, then delete the ticket.`,
          `\`${prefix}ticketsetup\` - Create the ticket category and transcript channel.`,
          `\`${prefix}ticketpanel\` - Send the Core/Pro ticket selector.`,
          `\`${prefix}link social #channel\` - Use an existing social alert channel.`,
          `\`${prefix}link owner @Role\` - Set who gets owner escalation tickets.`,
          `\`${prefix}link stripeemoji :emoji:\` - Set the Stripe button emoji.`,
          `\`${prefix}link paypalemoji :emoji:\` - Set the PayPal button emoji.`,
          `\`${prefix}escalate [reason]\` - Create a private owner escalation ticket.`,
          `\`${prefix}sociallatest\` - Post the latest social item now and sync the tracker.`,
          `\`${prefix}socialcheck\` - Check feeds for new items now.`,
          `\`${prefix}setup\` - Refresh roles, channels, and permissions.`,
          "",
          "Ticket buttons include Stripe, PayPal, and Delete. Close and transcripts are available as commands.",
        ].join("\n"),
        0x2f80ed,
      ),
    ],
  });
}

async function announceMemberJoin(member) {
  const guildData = getGuildStore(member.guild.id);
  const verifiedRoleId = guildData.roles.verified;

  if (verifiedRoleId) {
    await member.roles.add(verifiedRoleId, "Auto verified member role").catch((error) => {
      console.error(`Could not auto-role ${member.user.tag}:`, error.message);
    });
  }

  const welcomeChannel = guildData.channels.welcome
    ? await member.guild.channels.fetch(guildData.channels.welcome).catch(() => null)
    : null;
  if (!welcomeChannel) return;

  await welcomeChannel.send({
    embeds: [
      new EmbedBuilder()
        .setColor(0xffffff)
        .setDescription(`Welcome to Dash Delay and Performance, **${member.user.tag}**.`)
        .setThumbnail(member.user.displayAvatarURL({ size: 128 }))
        .setTimestamp(),
    ],
  });
}

async function announceMemberLeave(member) {
  const guildData = getGuildStore(member.guild.id);
  const leaveChannel = guildData.channels.leave
    ? await member.guild.channels.fetch(guildData.channels.leave).catch(() => null)
    : null;
  if (!leaveChannel) return;

  await leaveChannel.send({
    embeds: [
      new EmbedBuilder()
        .setColor(0xffffff)
        .setDescription(`-> **${member.user.tag}** left the server.`)
        .setThumbnail(member.user.displayAvatarURL({ size: 128 }))
        .setTimestamp(),
    ],
  });
}

function feedDefinitions() {
  const feeds = [];
  const youtubeChannelId = process.env.YOUTUBE_CHANNEL_ID;
  const xFeedUrl = process.env.X_RSS_FEED_URL;

  if (youtubeChannelId) {
    feeds.push({
      id: `youtube:${youtubeChannelId}`,
      label: "YouTube",
      url: `https://www.youtube.com/feeds/videos.xml?channel_id=${youtubeChannelId}`,
      color: 0xff0000,
    });
  }

  if (xFeedUrl) {
    feeds.push({
      id: `x:${xFeedUrl}`,
      label: "X",
      url: xFeedUrl,
      color: 0x111111,
    });
  }

  return feeds;
}

function getItemId(item) {
  return item.guid || item.id || item.link;
}

function getItemDate(item) {
  const value = item.isoDate || item.pubDate;
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : new Date();
}

function sortFeedItems(items) {
  return [...items].sort((a, b) => getItemDate(a).getTime() - getItemDate(b).getTime());
}

async function announceFeedItem(channel, feed, item) {
  await channel.send({
    embeds: [
      new EmbedBuilder()
        .setTitle(`New ${feed.label} Post`)
        .setDescription(`[${item.title || "Open post"}](${item.link})`)
        .setColor(0xffffff)
        .setTimestamp(getItemDate(item)),
    ],
  });
}

async function pollSocialFeeds(options = {}) {
  const feeds = feedDefinitions();
  if (!feeds.length || !client.isReady()) return;

  const announceLatest = Boolean(options.announceLatest);
  const targetGuildId = options.guildId;
  const results = [];

  for (const guild of client.guilds.cache.values()) {
    if (targetGuildId && guild.id !== targetGuildId) continue;

    const guildData = getGuildStore(guild.id);
    const channelId = process.env.SOCIAL_ANNOUNCE_CHANNEL_ID || guildData.channels.social;
    if (!channelId) continue;

    const channel = await guild.channels.fetch(channelId).catch(() => null);
    if (!channel) continue;

    for (const feed of feeds) {
      const key = `${guild.id}:${feed.id}`;
      try {
        const parsed = await parser.parseURL(feed.url);
        const items = sortFeedItems(parsed.items || []).filter((item) => getItemId(item) && item.link);
        const latest = items[items.length - 1];
        if (!latest) {
          results.push(`${feed.label}: no items found`);
          continue;
        }

        const lastSeen = store.socials[key];
        if (announceLatest) {
          await announceFeedItem(channel, feed, latest);
          store.socials[key] = getItemId(latest);
          saveStore();
          results.push(`${feed.label}: posted latest item`);
          continue;
        }

        if (!lastSeen) {
          store.socials[key] = getItemId(latest);
          saveStore();
          results.push(`${feed.label}: synced latest item`);
          continue;
        }

        const lastSeenIndex = items.findIndex((item) => getItemId(item) === lastSeen);
        const newItems = lastSeenIndex >= 0 ? items.slice(lastSeenIndex + 1) : [latest];
        if (!newItems.length) {
          results.push(`${feed.label}: no new items`);
          continue;
        }

        for (const item of newItems) {
          await announceFeedItem(channel, feed, item);
          store.socials[key] = getItemId(item);
          saveStore();
        }
        results.push(`${feed.label}: posted ${newItems.length} new item(s)`);
      } catch (error) {
        console.log(`Social feed skipped (${feed.label}): ${error.message}`);
        results.push(`${feed.label}: failed (${error.message})`);
      }
    }
  }

  return results;
}

async function linkExistingResource(message, args) {
  if (!canManageGuild(message.member)) {
    await respondToCommand(message, "You need Manage Server permission to link existing channels or roles.");
    return;
  }

  let type = args.shift()?.toLowerCase();
  const guildData = getGuildStore(message.guild.id);
  if (type === "emoji") {
    const kind = args.shift()?.toLowerCase();
    if (kind === "stripe" || kind === "paypal") type = `${kind}emoji`;
  }

  const channelLinks = {
    welcome: "welcome",
    leave: "leave",
    social: "social",
    announcements: "social",
  };

  const roleLinks = {
    verified: "verified",
    member: "verified",
    staff: "ticketStaff",
    ticketstaff: "ticketStaff",
    customer: "customer",
  };

  if (channelLinks[type]) {
    const channel = pickMentionedChannel(message, args);
    if (!channel || channel.type !== ChannelType.GuildText) {
      await respondToCommand(message, "Mention a text channel or run the command inside the channel you want to link.");
      return;
    }

    guildData.channels[channelLinks[type]] = channel.id;
    saveStore();
    await respondToCommand(message, `Linked ${type} to ${channel}.`);
    return;
  }

  if (roleLinks[type]) {
    const role = pickMentionedRole(message, args);
    if (!role) {
      await respondToCommand(message, "Mention the role you want to link.");
      return;
    }

    guildData.roles[roleLinks[type]] = role.id;
    saveStore();
    await respondToCommand(message, `Linked ${type} role to **${role.name}**.`);
    return;
  }

  if (type === "owner" || type === "escalation") {
    const role = pickMentionedRole(message, args);
    if (role) {
      guildData.ownerTarget = { type: "role", id: role.id };
      saveStore();
      await respondToCommand(message, `Linked owner escalation to **${role.name}**.`);
      return;
    }

    const user = pickMentionedUser(message, args);
    if (user) {
      guildData.ownerTarget = { type: "user", id: user.id };
      saveStore();
      await respondToCommand(message, `Linked owner escalation to **${user.tag}**.`);
      return;
    }

    await respondToCommand(message, "Mention the owner role or owner user you want escalation 2 to use.");
    return;
  }

  if (type === "stripeemoji" || type === "paypalemoji") {
    const kind = type.replace("emoji", "");
    const emoji = pickCustomEmoji(message, args);
    if (!emoji?.id) {
      await respondToCommand(message, `Send the custom ${kind} emoji with the command, like \`${prefix}link ${kind}emoji :${kind}:\`.`);
      return;
    }

    guildData.emojis = guildData.emojis || {};
    guildData.emojis[kind] = emoji.id;
    saveStore();
    await respondToCommand(message, `Linked ${kind} button emoji.`);
    return;
  }

  await respondToCommand(message, 
    [
      "Use one of these:",
      `\`${prefix}link social #channel\``,
      `\`${prefix}link welcome #channel\``,
      `\`${prefix}link leave #channel\``,
      `\`${prefix}link staff @role\``,
      `\`${prefix}link verified @role\``,
      `\`${prefix}link owner @role\``,
      `\`${prefix}link owner @user\``,
      `\`${prefix}link stripeemoji :stripe:\``,
      `\`${prefix}link paypalemoji :paypal:\``,
      "",
      `Ticket channels and transcript logs are created automatically by \`${prefix}ticketsetup\`, \`${prefix}core\`, or \`${prefix}pro\`.`,
    ].join("\n"),
  );
}

client.once(Events.ClientReady, async () => {
  console.log(`Logged in as ${client.user.tag}`);

  for (const guild of client.guilds.cache.values()) {
    getGuildStore(guild.id);
  }
  saveStore();

  const minutes = Math.max(Number(process.env.SOCIAL_POLL_MINUTES || 10), 1);
  setInterval(pollSocialFeeds, minutes * 60 * 1000);
  pollSocialFeeds().catch((error) => console.log("Initial social poll skipped:", error.message));
});

client.on(Events.GuildMemberAdd, announceMemberJoin);
client.on(Events.GuildMemberRemove, announceMemberLeave);
client.on(Events.ChannelDelete, (channel) => {
  if (!channel.guild) return;
  const guildData = getGuildStore(channel.guild.id);
  if (!guildData.tickets?.[channel.id]) return;
  markTicketMissing(guildData, channel.id);
  saveStore();
});

client.on(Events.MessageCreate, async (message) => {
  if (!message.guild || message.author.bot || !message.content.startsWith(prefix)) return;
  if (!rememberId(processedMessageIds, message.id)) return;

  const [rawCommand, ...args] = message.content.slice(prefix.length).trim().split(/\s+/);
  const command = rawCommand?.toLowerCase();

  try {
    if (command === "setup") {
      deleteCommandMessage(message);
      if (!canManageGuild(message.member)) {
        await respondToCommand(message, "You need Manage Server permission to run setup.");
        return;
      }

      const guildData = await ensureGuildSetup(message.guild);
      const panelChannel = await message.guild.channels.fetch(guildData.channels.ticketPanel).catch(() => null);
      if (panelChannel) await sendTicketPanel(panelChannel);

      await respondToCommand(message, "Setup complete. Roles, channels, permissions, ticket panel, and transcript channel are ready.");
      return;
    }

    if (command === "ticketpanel") {
      deleteCommandMessage(message);
      if (!canManageGuild(message.member)) {
        await respondToCommand(message, "You need Manage Server permission to post the ticket panel.");
        return;
      }

      await ensureTicketInfra(message.guild);
      await sendTicketPanel(message.channel);
      return;
    }

    if (command === "ticketsetup") {
      deleteCommandMessage(message);
      if (!canManageGuild(message.member)) {
        await respondToCommand(message, "You need Manage Server permission to set up ticket channels.");
        return;
      }

      const guildData = await ensureTicketInfra(message.guild);
      await respondToCommand(message, 
        `Ticket system is ready. New tickets will be created under <#${guildData.categories.tickets}> and transcripts will save in <#${guildData.channels.transcripts}>.`,
      );
      return;
    }

    if (command === "link" || command === "setchannel" || command === "setrole") {
      deleteCommandMessage(message);
      await linkExistingResource(message, args);
      return;
    }

    if (command === "sociallatest" || command === "fetchlatest") {
      deleteCommandMessage(message);
      if (!canManageGuild(message.member)) {
        await respondToCommand(message, "You need Manage Server permission to fetch the latest social posts.");
        return;
      }

      const results = await pollSocialFeeds({ guildId: message.guild.id, announceLatest: true });
      await respondToCommand(message, results?.length ? results.join("\n") : "No social feeds or social channel are configured.");
      return;
    }

    if (command === "socialcheck") {
      deleteCommandMessage(message);
      if (!canManageGuild(message.member)) {
        await respondToCommand(message, "You need Manage Server permission to check social feeds.");
        return;
      }

      const results = await pollSocialFeeds({ guildId: message.guild.id });
      await respondToCommand(message, results?.length ? results.join("\n") : "No social feeds or social channel are configured.");
      return;
    }

    if (command === "anydesk") {
      deleteCommandMessage(message);
      await sendAnydesk(message);
      return;
    }

    if (command === "aq") {
      deleteCommandMessage(message);
      await sendAnydeskConsent(message);
      return;
    }

    if (command === "win") {
      deleteCommandMessage(message);
      await sendWindowsLink(message);
      return;
    }

    if (command === "help") {
      deleteCommandMessage(message);
      await sendHelpMessage(message);
      return;
    }

    if (command === "core" || command === "pro" || command === "support" || command === "buy" || command === "ticket") {
      deleteCommandMessage(message);
      const sectionArg = command === "ticket" ? args[0]?.toLowerCase() : command;
      const section = normalizeTicketType(sectionArg);
      await createTicketFromMessage(message, section);
      return;
    }

    if (command === "staffhelp") {
      deleteCommandMessage(message);
      await sendStaffHelpMessage(message);
      return;
    }

    if (command === "esculate" || command === "escalate" || command === "ownerescalate") {
      deleteCommandMessage(message);
      await handleOwnerEscalate(message, args);
      return;
    }

    if (command === "close" || command === "delete" || command === "transcript" || command === "done") {
      deleteCommandMessage(message);
      const guildData = getGuildStore(message.guild.id);
      if (!isTicketChannel(message.channel, guildData)) return;
      if (!canManageTicket(message.member, guildData)) {
        await respondToCommand(message, "Only ticket staff can use that ticket command.");
        return;
      }

      if (command === "close") await closeTicket(message.channel, guildData, message.author);
      if (command === "delete") await deleteTicket(message.channel, guildData, message.author);
      if (command === "transcript") {
        await sendTranscript(message.channel, guildData, `Transcript requested by ${message.author.tag}`);
        await respondToCommand(message, "Transcript saved.");
      }
      if (command === "done") await markTicketReady(message.channel, guildData, message.author);
    }
  } catch (error) {
    console.error(`Command failed (${command}):`, error);
    await respondToCommand(message, "Something went wrong while running that command. Check the bot console for details.").catch(() => null);
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  if ((!interaction.isButton() && !interaction.isStringSelectMenu()) || !interaction.guild) return;
  if (!rememberId(processedInteractionIds, interaction.id)) return;

  const guildData = getGuildStore(interaction.guild.id);

  try {
    if (interaction.isStringSelectMenu()) {
      if (interaction.customId !== "ticket:type") return;
      await createTicket(interaction, normalizeTicketType(interaction.values[0]));
      return;
    }

    const [scope, action, value] = interaction.customId.split(":");
    if (scope !== "ticket") return;

    if (action === "create") {
      await createTicket(interaction, value);
      return;
    }

    if (!isTicketChannel(interaction.channel, guildData)) {
      await interaction.reply({ content: "This is not a ticket channel.", flags: MessageFlags.Ephemeral });
      return;
    }

    if (!canManageTicket(interaction.member, guildData)) {
      await interaction.reply({ content: "Only ticket staff can use that button.", flags: MessageFlags.Ephemeral });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    if (action === "close") await closeTicket(interaction.channel, guildData, interaction.user);
    if (action === "reopen") await reopenTicket(interaction.channel, guildData, interaction.user);
    if (action === "transcript") await sendTranscript(interaction.channel, guildData, `Transcript requested by ${interaction.user.tag}`);
    if (action === "delete") await deleteTicket(interaction.channel, guildData, interaction.user);

    await interaction.editReply("Done.");
  } catch (error) {
    console.error(`Interaction failed (${interaction.customId}):`, error);
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: "Something went wrong. Check the bot console for details." }).catch(() => null);
    } else {
      await interaction
        .reply({ content: "Something went wrong. Check the bot console for details.", flags: MessageFlags.Ephemeral })
        .catch(() => null);
    }
  }
});

const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error("Missing DISCORD_TOKEN. Copy .env.example to .env and add your bot token.");
  process.exit(1);
}

client.login(token);
