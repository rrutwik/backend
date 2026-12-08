import { Router } from 'express';
import mongoose from 'mongoose';
import { Routes } from '@interfaces/routes.interface';
import { cache } from '@/cache';

async function databaseIsUp(): Promise<boolean> {
  try {
    await mongoose.connection.db.admin().ping();
    return true;
  } catch {
    return false;
  }
}

export class IndexRoute implements Routes {
  public path = '/';
  public router = Router();

  constructor() {
    this.initializeRoutes();
  }

  private initializeRoutes() {
    this.router.get(`${this.path}`, (req, res) => res.status(200).json({
      status: "Online"
    }));
    // For monitoring: unlike "/", fails when the database or Redis cannot be reached.
    this.router.get(`${this.path}health`, async (req, res) => {
      const [database, redis] = await Promise.all([databaseIsUp(), cache.testConnection()]);
      return res.status(database && redis ? 200 : 503).json({ database, redis });
    });
  }
}
