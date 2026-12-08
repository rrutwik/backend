import { NextFunction, Request, Response } from 'express';
import Container from 'typedi';
import { IFSCService } from '@/services/ifsc.service';
import { boundedInt, queryString } from '@/utils/query';

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
// Past the number of branches in the data, so every page stays reachable.
const MAX_OFFSET = 200_000;

export class IFSCController {
  public ifscService = Container.get(IFSCService);

  public getByIFSC = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ifsc = String(req.params.ifsc);
      const data = await this.ifscService.getByIFSC(ifsc);
      if (!data) return res.status(404).json({ message: 'IFSC not found' });
      return res.status(200).json({ data });
    } catch (error) {
      next(error);
    }
  };

  public search = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { query } = req;
      const result = await this.ifscService.search({
        q: queryString(query.q),
        bank: queryString(query.bank),
        bank_code: queryString(query.bank_code),
        branch: queryString(query.branch),
        city: queryString(query.city),
        district: queryString(query.district),
        state: queryString(query.state),
        limit: boundedInt(query.limit, DEFAULT_LIMIT, 1, MAX_LIMIT),
        offset: boundedInt(query.offset, 0, 0, MAX_OFFSET),
      });
      return res.status(200).json({ data: result });
    } catch (error) {
      next(error);
    }
  };

  public banks = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await this.ifscService.distinctBanks(queryString(req.query.city));
      return res.status(200).json({ data });
    } catch (error) {
      next(error);
    }
  };

  public cities = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await this.ifscService.distinctCities(queryString(req.query.bank));
      return res.status(200).json({ data });
    } catch (error) {
      next(error);
    }
  };

  public branches = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await this.ifscService.distinctBranches(queryString(req.query.bank), queryString(req.query.city));
      return res.status(200).json({ data });
    } catch (error) {
      next(error);
    }
  };
}
