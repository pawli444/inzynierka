declare global {
  namespace Express {
    interface User {
      id: string;
      role: string;
    }

    interface Request {
      correlationId?: string;
      user?: User;
    }
  }
}

export {};
