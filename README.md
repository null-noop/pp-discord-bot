# Plane Shop Refresh Discord Bot

This bot posts `Plane shop has refreshed!` to a configured Discord channel every day at 00:00 UTC.

## Setup

1. Install [Node.js](https://nodejs.org/) 18 or newer.
2. Create a Discord application and add its bot to your server using the `bot` and `applications.commands` scopes. Enable **Server Members Intent** under **Bot > Privileged Gateway Intents** for `/members` and role assignment. Give the bot **Manage Roles**, and move its role above all licence roles in **Server Settings > Roles**. In panel channels, it also needs **View Channel**, **Send Messages**, **Read Message History**, and **Add Reactions**. In the configured notification channel, grant it **Mention @everyone, @here, and All Roles** so it can ping notification roles.
3. Copy `.sample` to `.env` and set:
   - `DISCORD_TOKEN` to the bot token.
   - `DISCORD_CHANNEL_ID` to the channel where the message should be posted. Enable Developer Mode in Discord, then right-click the channel and choose **Copy Channel ID**.
   - `CLAIM_REQUEST_CHANNEL_ID` to the separate server channel where plane claim requests should be sent.
4. Start the bot with Docker Compose:

   ```sh
   docker compose up -d --build
   ```

View its logs with `docker compose logs -f`; stop it with `docker compose down`.

An administrator can run `/licences channel:#roles` to post a reaction panel. Users can react to add the matching licence role and remove their reaction to remove it.

An administrator can run `/notifications channel:#roles` to create the **Plane Shop Refresh** and **Global Event Reset** opt-in roles and post their reaction panel. The bot mentions the matching role in the daily shop refresh, Wednesday event preview reminder, and Thursday reset notification.

## Aircraft assignments

Members with the **Chief Pilot** role can add aircraft with `/aircraft add type:Sparrow registration:N123`. The type is selected from the wiki fleet list, excluding barn finds, and updates when fleet data is refreshed. Administrators can assign one pilot with `/aircraft assign registration:N123 pilot:@member` and remove that pilot with `/aircraft unassign registration:N123`. Unassign a pilot before assigning someone else. Registrations are unique per server and case-insensitive.

Anyone in the server can use `/aircraft list` to see all registered aircraft and pilots without notifying them. Large lists are sent in consecutive messages to fit Discord's message limit. Use `/aircraft request registration:N123` to ask for an unassigned plane. The bot posts the request in `CLAIM_REQUEST_CHANNEL_ID` and mentions the server's **Chief Pilot** role; an administrator must assign the pilot manually. Requests do not reserve planes.

The claim channel must be in the same server, and the bot needs View Channel and Send Messages there. The Chief Pilot role must be mentionable, or the bot must have **Mention @everyone, @here, and All Roles** in that channel. Exactly one role named Chief Pilot must exist.

Assignments are stored in `state/aircraft.json`, separate from the wiki fleet data. Docker Compose keeps them in the `aircraft-state` volume across container rebuilds; back up this volume to preserve the records. Direct Node.js runs store the file in the working directory's `state` folder.

The Compose service restarts automatically unless stopped. The bot sends at the next 00:00 UTC after startup and does not send catch-up messages if it was offline at midnight. To run it directly with Node.js instead, install dependencies with `npm install` and use `npm start`.

The bot also registers a `/ping` slash command, which replies `Pong!`, and an administrator-only `/members` command that posts a text table of members with the Chief Pilot, Captain, or First Officer role. Listed licence roles appear by abbreviation, with up to 20 members per page. Choose a licence abbreviation to filter, such as `/members licence:HVY`, or use `/members page:2` to view another page.

## Aircraft data

Use `/plane name:Sparrow` to show an aircraft's seats, cargo, speed, range, runway, licence, and price. Barn finds also show their restoration cost and expected duration, and responses include a link to the aircraft's wiki page. Add `compare:Skylark` to compare two aircraft in a table.

Fleet data is stored in `data/fleet.json`. Refresh it manually with:

```sh
npm run refresh-fleet
```

A server administrator can also run `/fleet-refresh` while the bot is running. Both methods scrape the NimbleBit fleet wiki and replace the local snapshot atomically. Restarting the bot is not required after an in-bot refresh; restart it after refreshing through the command line so it reloads the updated file.
