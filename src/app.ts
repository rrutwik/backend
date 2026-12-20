import 'reflect-metadata';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import { NODE_ENV, PORT, HOST, LOG_FORMAT, CREDENTIALS, ORIGINS } from '@config';
import { dbConnection } from '@database';
import { Routes } from '@interfaces/routes.interface';
import { ErrorMiddleware } from '@middlewares/error.middleware';
import { logger, stream } from '@utils/logger';
import cors from 'cors';
import { cache } from './cache';
import http from 'http';

export class App {
  public app: express.Application;
  public env: string;
  public port: string | number;
  public server: http.Server;
  /** True once Mongo and Redis are connected; false if they could not be (the process then exits). */
  public ready: Promise<boolean>;

  constructor(routes: Routes[]) {
    this.app = express();
    this.server = http.createServer(this.app);
    this.env = NODE_ENV || 'development';
    this.port = PORT || 3000;
    try {
      this.ready = this.connectToDatabase();
      this.initializeMiddlewares();
      this.initializeRoutes(routes);
      this.initializeErrorHandling();
    } catch (error) {
      console.error(error);
    }
  }

  public listen() {
    this.server.listen({ port: Number(this.port), host: HOST }, () => {
      logger.info(`=================================`);
      logger.info(`======= ENV: ${this.env} =======`);
      logger.info(`🚀 App listening on ${HOST ?? 'all interfaces'}, port ${this.port}`);
      logger.info(`=================================`);
    });
  }

  public getApp() {
    return this.app;
  }

  private async connectToDatabase(): Promise<boolean> {
    try {
      logger.info('Connecting to the database...');
      await dbConnection();
      logger.info('Database connected');
      const redisConnected = await cache.testConnection();
      if (!redisConnected) {
        logger.error('Redis connection failed');
        process.kill(process.pid, 'SIGINT');
      }
      return redisConnected;
    } catch (error) {
      logger.error(`Error connecting to the database: ${error}`);
      process.kill(process.pid, 'SIGINT');
      return false;
    }
  }

  private initializeMiddlewares() {
    this.app.use(morgan(LOG_FORMAT, { stream: stream }));
    const origins = ORIGINS ? ORIGINS.split(',').map((origin) => origin.trim()) : [];
    // One proxy in front. "true" would let any client claim any address in X-Forwarded-For.
    this.app.set("trust proxy", 1);
    this.app.use(cors({ origin: origins, credentials: CREDENTIALS }));
    this.app.use(helmet());
    this.app.use(compression());
    this.app.use(express.json());
    this.app.use(express.urlencoded({ extended: true }));
    // A request without a body leaves req.body undefined, which the controllers do not expect.
    this.app.use((req, _res, next) => {
      req.body ??= {};
      next();
    });
    this.app.use(cookieParser());
  }

  private initializeRoutes(routes: Routes[]) {
    routes.forEach(route => {
      this.app.use('/', route.router);
    });
  }

  private initializeErrorHandling() {
    this.app.use(ErrorMiddleware);
  }
}
