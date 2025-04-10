import express, { Request, Response, NextFunction } from 'express';
import { appConfig } from './lib/config';
import { logger } from './lib/logger'; // Import the logger
// ... other imports
import userRoutes from './routes/users'; // Assuming user routes exist

const app = express();

// ... middleware setup (like express.json())

// Example: Using logger in a simple route (replace console.log)
app.get('/', (req: Request, res: Response) => {
    logger.info('Root route accessed', { ip: req.ip }); // Use logger.info instead of console.log
    res.send('Hello World!');
});

// Mount user routes
app.use('/users', userRoutes);

// ... other routes

// Error handling middleware (replace console.error)
app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
    logger.error('Unhandled error occurred', { // Use logger.error instead of console.error
        error: err.message,
        stack: err.stack,
        path: req.path,
        method: req.method
    });
    res.status(500).send('Something broke!');
});


app.listen(appConfig.port, () => {
    // Use logger.info for startup message instead of console.log
    logger.info(`Server listening on port ${appConfig.port}`);
}); 