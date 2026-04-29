# Discord Ticket Bot

This bot includes:

- `!setup` to create roles, welcome/leave/social/transcript/ticket channels, and permissions.
- `!link` to connect the bot to channels and roles that already exist.
- Auto role on join: `Verified Member`.
- Welcome and leave alerts.
- Ticket creation with `!core`, `!pro`, or a select menu with `Core Tier` and `Pro Tier`.
- Ticket buttons for close, reopen, transcript, and delete.
- `!done` renames an active ticket channel to `ready-for-tweak`.
- Payment links in generated ticket embeds.
- Auto transcript when a ticket is closed or deleted.
- `!escalate` inside tickets to create an owner escalation channel, capped at 2 open escalation channels.
- `!anydesk` to send the local AnyDesk installer file.
- `!AQ` to send a red AnyDesk consent/security explanation embed.
- Social post polling for YouTube and a configurable X/Twitter RSS feed.

## Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy the env file:

   ```bash
   cp .env.example .env
   ```

3. Put your Discord bot token in `.env`.

4. In the Discord Developer Portal, enable these bot intents:

   - Server Members Intent
   - Message Content Intent

5. Invite the bot with these permissions:

   - Manage Roles
   - Manage Channels
   - Manage Messages
   - Send Messages
   - Embed Links
   - Attach Files
   - Read Message History
   - View Channels

6. Start it:

   ```bash
   npm start
   ```

7. In your Discord server, either run setup to create everything:

   ```text
   !setup
   ```

   Or link the bot into existing channels and roles:

   ```text
   !link social #announcements
   !link welcome #welcome
   !link leave #leave
   !link staff @Ticket Staff
   !link verified @Verified Member
   !link owner @OwnerRole
   !link stripeemoji :stripe:
   !link paypalemoji :paypal:
   ```

   Ticket channels and transcript logs do not need to exist already. The bot creates them automatically when someone opens a ticket. Staff can also create the ticket area first with:

   ```text
   !ticketsetup
   ```

8. Users can open tickets with:

   ```text
   !core
   !pro
   !ticket core
   !ticket pro
   ```

9. Run this in any channel if you want to post the ticket selector there:

   ```text
   !ticketpanel
   ```

10. To post the current latest social item immediately and sync the tracker:

   ```text
   !sociallatest
   ```

   To check for new posts manually:

   ```text
   !socialcheck
   ```

## Notes

- The bot can only assign roles below its highest Discord role. Move the bot role above `Verified Member` and `Ticket Staff`.
- X/Twitter feeds often require a working RSSHub instance or official API-backed feed. Change `X_RSS_FEED_URL` in `.env` if the default public RSSHub URL stops working.
