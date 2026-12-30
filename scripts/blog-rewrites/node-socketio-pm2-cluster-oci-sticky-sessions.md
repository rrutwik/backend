The backend for CardChess, my card and chess game, runs Socket.IO on two PM2 cluster processes on an Oracle Cloud ARM server. It doesn't use sticky sessions. It uses WebSocket-only connections and a Redis adapter. This post explains why that works and what you give up.

## The problem with several processes

By default, a Socket.IO client starts with HTTP long polling and then upgrades to WebSocket. Long polling is a series of separate HTTP requests that share one session ID.

With PM2 cluster mode, those requests can land on different processes. The first request creates a session in process A. If the next one goes to process B, that process doesn't know the session and answers with `Session ID unknown`.

There are two ways out:

- **Sticky sessions:** always send the same client to the same process.
- **WebSocket only:** skip long polling, so there is one connection and nothing to route twice.

[Socket.IO's guide](https://socket.io/docs/v4/using-multiple-nodes/) covers both.

## Why WebSocket only

A WebSocket is one long connection. PM2 gives it to one process, and it stays there until it closes. No extra routing is needed.

The client setting is one line:

```ts
const socket = io(API_BASE_URL, {
  transports: ['websocket'],
  reconnection: true,
  reconnectionAttempts: Infinity,
})
```

**The cost:** a client on a network that blocks WebSockets can't connect at all, because there is no polling to fall back to. For a live game I accept that. If your users are on strict office networks, use sticky sessions instead.

## The Redis adapter

WebSocket only fixes connecting. It doesn't fix broadcasting.

Each process knows only its own sockets. If two players are in the same game but on different processes, `io.to(room).emit()` reaches only one of them. The Redis adapter passes each message to the other process:

```ts
import { createAdapter } from '@socket.io/redis-adapter'
import Redis from 'ioredis'

const pubClient = new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: null })
const subClient = pubClient.duplicate()

await pubClient.connect()
await subClient.connect()

io.adapter(createAdapter(pubClient, subClient))
```

You need this with sticky sessions too. They solve a different problem.

## The PM2 config

```js
module.exports = {
  apps: [
    {
      name: 'backend',
      script: 'dist/server.js',
      exec_mode: 'cluster',
      instances: 2,
      wait_ready: true,
      listen_timeout: 10000,
      kill_timeout: 120 * 1000,
      max_memory_restart: '500M',
    },
  ],
}
```

With `wait_ready`, PM2 waits for the new process to say it is ready before it stops the old one. The server sends that signal only after it has connected to MongoDB and Redis:

```ts
process.send?.('ready')
```

## Run background jobs once

Two processes also means that every timer runs twice. The matchmaking job should run in one process only, so the server checks its instance number:

```ts
const instanceId = process.env.NODE_APP_INSTANCE
if (!instanceId || instanceId === '0') {
  await startJobs()
}
```

I got this wrong at first. The code checked `INSTANCE_ID`, which PM2 wasn't setting, so the condition was always true and both processes ran the jobs. PM2 calls it `NODE_APP_INSTANCE` by default. Log the value once in production to be sure.

## Reconnecting is your job too

After a reconnect, the client has a new socket ID, and it may be on the other process. The server no longer knows which game it was watching. The client has to remember and ask again:

```ts
socket.on('connect', () => {
  if (currentGameId) socket.emit('join_game', { gameId: currentGameId })
})
```

There is one more case. Socket.IO retries when the network drops, but not when the server refuses or closes the connection. Check `socket.active`, and if it is false, call `connect()` yourself after a delay:

```ts
socket.on('disconnect', () => {
  if (!socket.active) setTimeout(() => socket.connect(), retryDelayMs)
})
```

Increase the delay each time, so that a client with a bad login doesn't keep hitting the server.

## How to test it

1. Run at least two processes.
2. Log `process.pid` for each connection.
3. Connect two clients until they are on different processes.
4. Send a message to a room and check that both receive it.
5. Run `pm2 reload` with both connected and check that they come back to the same room.

Step 3 matters. If both clients land on the same process, a missing Redis adapter looks fine.

## Key takeaway

There are two separate problems. Connecting needs either sticky sessions or WebSocket-only clients. Broadcasting needs an adapter such as Redis in both cases. If you can live without long polling, WebSocket only is the simpler setup.
