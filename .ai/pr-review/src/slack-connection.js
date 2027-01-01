import bolt from '@slack/bolt'

const { SocketModeReceiver } = bolt

/**
 * How reconnecting retries while the network's down. Slack's own settings
 * have no longest wait, and exit the bridge once they run out of retries.
 */
const RECONNECT_RETRIES = {
  forever: true,
  // Enough for the waits to grow to the longest, which then repeats.
  retries: 15,
  factor: 1.3,
  maxTimeout: 30 * 1000
}

/**
 * The bridge's connection to Slack, which reconnects itself however long the
 * network's down.
 * @param {{ appToken: string, logLevel: import('@slack/bolt').LogLevel }} options - The app-level token, and what to log
 * @returns {import('@slack/bolt').SocketModeReceiver} The connection, for Bolt to receive events from
 */
export const createSlackReceiver = ({ appToken, logLevel }) =>
  new SocketModeReceiver({
    appToken,
    logLevel,
    installerOptions: { clientOptions: { retryConfig: RECONNECT_RETRIES } }
  })

/**
 * Catches up each time Slack reconnects, as it drops events it couldn't
 * deliver for more than a few minutes, such as while the Mac was asleep. Call
 * it once connected, so the first connection doesn't count.
 * @param {{ receiver: import('@slack/bolt').SocketModeReceiver, catchUp: () => Promise<void>, logger: Pick<import('./types.js').Logger, 'info' | 'warn'> }} options - The connection, what to do after a reconnect, and where to log it
 */
export function onReconnect({ receiver, catchUp, logger }) {
  receiver.client.on('connected', async () => {
    logger.info('Reconnected to Slack')
    try {
      await catchUp()
    } catch (error) {
      logger.warn(
        `Couldn't check Slack for links missed while disconnected: ${error.message}`
      )
    }
  })
}
