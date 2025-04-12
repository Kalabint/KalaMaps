import { PUBLIC_LOG_LEVEL } from '$env/static/public';

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LOG_LEVELS: Record<LogLevel, number> = {
    debug: 0,
    info: 1,
    warn: 2,
    error: 3
};

const clientSafeLogLevel = (PUBLIC_LOG_LEVEL || 'info') as LogLevel;
const currentLogLevel = LOG_LEVELS[clientSafeLogLevel] ?? LOG_LEVELS.info;

function formatMessage(level: LogLevel, message: string, ...args: unknown[]): string {
    const timestamp = new Date().toISOString();
    return `[${timestamp}] ${level.toUpperCase()}: ${message} ${args.map(arg => 
        typeof arg === 'object' ? JSON.stringify(arg) : arg
    ).join(' ')}`;
}

export const logger = {
    debug: (message: string, ...args: unknown[]): void => {
        if (currentLogLevel <= LOG_LEVELS.debug) {
            console.debug(formatMessage('debug', message, ...args));
        }
    },
    info: (message: string, ...args: unknown[]): void => {
        if (currentLogLevel <= LOG_LEVELS.info) {
            console.info(formatMessage('info', message, ...args));
        }
    },
    warn: (message: string, ...args: unknown[]): void => {
        if (currentLogLevel <= LOG_LEVELS.warn) {
            console.warn(formatMessage('warn', message, ...args));
        }
    },
    error: (message: string, ...args: unknown[]): void => {
        if (currentLogLevel <= LOG_LEVELS.error) {
            console.error(formatMessage('error', message, ...args));
        }
    }
}; 