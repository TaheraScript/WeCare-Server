import type { Server } from 'node:http';

import { mongodbAdapter } from '@better-auth/mongo-adapter';
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { fromNodeHeaders, toNodeHandler } from 'better-auth/node';
import { bearer, jwt } from 'better-auth/plugins';
import cors from 'cors';
import dotenv from 'dotenv';
import express, {
  type Application,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import createHttpError from 'http-errors';
import type { Db, MongoClient } from 'mongodb';
import mongoose, { model, Schema, type InferSchemaType } from 'mongoose';
import { ZodError, type ZodType } from 'zod';

dotenv.config();

function parsePort(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }

  const port = Number(value);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid PORT value: "${value}"`);
  }

  return port;
}

function requireEnv(name: string, value: string | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed) {
    throw new Error(`${name} is required`);
  }
  return trimmed;
}

const port = parsePort(process.env.PORT, 5000);
const betterAuthSecret = requireEnv(
  'BETTER_AUTH_SECRET',
  process.env.BETTER_AUTH_SECRET,
);

if (betterAuthSecret.length < 32) {
  throw new Error('BETTER_AUTH_SECRET must be at least 32 characters long');
}

const googleClientId = process.env.GOOGLE_CLIENT_ID?.trim() || undefined;
const googleClientSecret =
  process.env.GOOGLE_CLIENT_SECRET?.trim() || undefined;

if (Boolean(googleClientId) !== Boolean(googleClientSecret)) {
  throw new Error(
    'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together',
  );
}

const env = Object.freeze({
  NODE_ENV: process.env.NODE_ENV ?? 'development',
  PORT: port,
  MONGODB_URI: process.env.MONGODB_URI?.trim() || undefined,
  CORS_ORIGIN: process.env.CORS_ORIGIN?.trim() || '*',
  BETTER_AUTH_SECRET: betterAuthSecret,
  BETTER_AUTH_URL:
    process.env.BETTER_AUTH_URL?.trim() || `http://localhost:${port}`,
  GOOGLE_CLIENT_ID: googleClientId,
  GOOGLE_CLIENT_SECRET: googleClientSecret,
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN?.trim() || '7d',
});

type HttpError = createHttpError.HttpError;

function httpError(statusCode: number, message: string): HttpError {
  return createHttpError(statusCode, message);
}

function isHttpError(error: unknown): error is HttpError {
  return createHttpError.isHttpError(error);
}

const userSchema = new Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, 'Invalid email address'],
    },
    emailVerified: {
      type: Boolean,
      default: false,
    },
    image: {
      type: String,
      trim: true,
    },
    phone: {
      type: String,
      trim: true,
      match: [/^\+?[0-9\s-]{7,20}$/, 'Invalid phone number'],
    },
    role: {
      type: String,
      enum: ['patient', 'doctor', 'admin'],
      default: 'patient',
    },
    dateOfBirth: {
      type: Date,
    },
    gender: {
      type: String,
      enum: ['male', 'female', 'other'],
    },
    address: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  { timestamps: true, collection: 'users' },
);

userSchema.index({ role: 1, isActive: 1 });

type User = InferSchemaType<typeof userSchema>;
const UserModel = model<User>('User', userSchema);

const departmentSchema = new Schema(
  {
    name: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  { timestamps: true, collection: 'departments' },
);

departmentSchema.index({ isActive: 1 });

type Department = InferSchemaType<typeof departmentSchema>;
const DepartmentModel = model<Department>('Department', departmentSchema);

const doctorSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    department: {
      type: Schema.Types.ObjectId,
      ref: 'Department',
      required: true,
    },
    specialization: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    qualification: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    experienceYears: {
      type: Number,
      required: true,
      min: 0,
      max: 80,
      default: 0,
    },
    consultationFee: {
      type: Number,
      required: true,
      min: 0,
    },
    bio: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    isAvailable: {
      type: Boolean,
      default: true,
    },
  },
  { timestamps: true, collection: 'doctors' },
);

doctorSchema.index({ department: 1, isAvailable: 1 });
doctorSchema.index({ specialization: 1 });

type Doctor = InferSchemaType<typeof doctorSchema>;
const DoctorModel = model<Doctor>('Doctor', doctorSchema);

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

const appointmentSlotSchema = new Schema(
  {
    doctor: {
      type: Schema.Types.ObjectId,
      ref: 'Doctor',
      required: true,
    },
    date: {
      type: Date,
      required: true,
    },
    startTime: {
      type: String,
      required: true,
      match: [TIME_PATTERN, 'startTime must use HH:mm format'],
    },
    endTime: {
      type: String,
      required: true,
      match: [TIME_PATTERN, 'endTime must use HH:mm format'],
      validate: {
        validator: function (
          this: { startTime?: string },
          value: string,
        ): boolean {
          return !this.startTime || value > this.startTime;
        },
        message: 'endTime must be later than startTime',
      },
    },
    status: {
      type: String,
      enum: ['available', 'booked', 'cancelled', 'blocked'],
      default: 'available',
    },
  },
  { timestamps: true, collection: 'appointment_slots' },
);

appointmentSlotSchema.index(
  { doctor: 1, date: 1, startTime: 1 },
  { unique: true, name: 'unique_doctor_slot' },
);
appointmentSlotSchema.index({ doctor: 1, date: 1, status: 1 });

type AppointmentSlot = InferSchemaType<typeof appointmentSlotSchema>;
const AppointmentSlotModel = model<AppointmentSlot>(
  'AppointmentSlot',
  appointmentSlotSchema,
);

const appointmentSchema = new Schema(
  {
    patient: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    doctor: {
      type: Schema.Types.ObjectId,
      ref: 'Doctor',
      required: true,
    },
    department: {
      type: Schema.Types.ObjectId,
      ref: 'Department',
      required: true,
    },
    slot: {
      type: Schema.Types.ObjectId,
      ref: 'AppointmentSlot',
      required: true,
    },
    status: {
      type: String,
      enum: ['pending', 'confirmed', 'completed', 'cancelled'],
      default: 'pending',
    },
    reason: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    cancellationReason: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
  },
  { timestamps: true, collection: 'appointments' },
);

appointmentSchema.index(
  { slot: 1 },
  {
    unique: true,
    name: 'unique_active_appointment_per_slot',
    partialFilterExpression: {
      status: { $in: ['pending', 'confirmed', 'completed'] },
    },
  },
);
appointmentSchema.index({ patient: 1, status: 1, createdAt: -1 });
appointmentSchema.index({ doctor: 1, status: 1, createdAt: -1 });

type Appointment = InferSchemaType<typeof appointmentSchema>;
const AppointmentModel = model<Appointment>(
  'Appointment',
  appointmentSchema,
);

const paymentSchema = new Schema(
  {
    appointment: {
      type: Schema.Types.ObjectId,
      ref: 'Appointment',
      required: true,
      unique: true,
    },
    patient: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    amount: {
      type: Number,
      required: true,
      min: 0,
    },
    currency: {
      type: String,
      required: true,
      default: 'USD',
      uppercase: true,
      match: [/^[A-Z]{3}$/, 'currency must be a 3-letter ISO code'],
    },
    method: {
      type: String,
      required: true,
      enum: ['card', 'cash', 'bank_transfer', 'mobile_wallet', 'other'],
    },
    status: {
      type: String,
      enum: ['pending', 'paid', 'failed', 'refunded', 'cancelled'],
      default: 'pending',
    },
    transactionId: {
      type: String,
      trim: true,
      unique: true,
      sparse: true,
    },
    paidAt: {
      type: Date,
    },
  },
  { timestamps: true, collection: 'payments' },
);

paymentSchema.index({ patient: 1, createdAt: -1 });
paymentSchema.index({ status: 1, createdAt: -1 });

type Payment = InferSchemaType<typeof paymentSchema>;
const PaymentModel = model<Payment>('Payment', paymentSchema);

const medicationSchema = new Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 150,
    },
    dosage: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    frequency: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    duration: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    instructions: {
      type: String,
      trim: true,
      maxlength: 300,
    },
  },
  { _id: false },
);

const prescriptionSchema = new Schema(
  {
    appointment: {
      type: Schema.Types.ObjectId,
      ref: 'Appointment',
      required: true,
      unique: true,
    },
    patient: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    doctor: {
      type: Schema.Types.ObjectId,
      ref: 'Doctor',
      required: true,
    },
    medications: {
      type: [medicationSchema],
      required: true,
      validate: {
        validator: (value: unknown[]) =>
          Array.isArray(value) && value.length > 0,
        message: 'At least one medication is required',
      },
    },
    notes: {
      type: String,
      trim: true,
      maxlength: 2000,
    },
  },
  { timestamps: true, collection: 'prescriptions' },
);

prescriptionSchema.index({ patient: 1, createdAt: -1 });
prescriptionSchema.index({ doctor: 1, createdAt: -1 });

type Prescription = InferSchemaType<typeof prescriptionSchema>;
const PrescriptionModel = model<Prescription>(
  'Prescription',
  prescriptionSchema,
);

const consultationNoteSchema = new Schema(
  {
    appointment: {
      type: Schema.Types.ObjectId,
      ref: 'Appointment',
      required: true,
      unique: true,
    },
    doctor: {
      type: Schema.Types.ObjectId,
      ref: 'Doctor',
      required: true,
    },
    patient: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    chiefComplaint: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    diagnosis: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2000,
    },
    notes: {
      type: String,
      required: true,
      trim: true,
      maxlength: 5000,
    },
    followUpDate: {
      type: Date,
    },
  },
  { timestamps: true, collection: 'consultation_notes' },
);

consultationNoteSchema.index({ patient: 1, createdAt: -1 });
consultationNoteSchema.index({ doctor: 1, createdAt: -1 });

type ConsultationNote = InferSchemaType<typeof consultationNoteSchema>;
const ConsultationNoteModel = model<ConsultationNote>(
  'ConsultationNote',
  consultationNoteSchema,
);

const supportTicketSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, 'Invalid email address'],
    },
    subject: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    message: {
      type: String,
      required: true,
      trim: true,
      maxlength: 5000,
    },
    status: {
      type: String,
      enum: ['open', 'in_progress', 'resolved', 'closed'],
      default: 'open',
    },
    priority: {
      type: String,
      enum: ['low', 'medium', 'high'],
      default: 'medium',
    },
  },
  { timestamps: true, collection: 'support_tickets' },
);

supportTicketSchema.index({ status: 1, createdAt: -1 });
supportTicketSchema.index({ email: 1 });

type SupportTicket = InferSchemaType<typeof supportTicketSchema>;
const SupportTicketModel = model<SupportTicket>(
  'SupportTicket',
  supportTicketSchema,
);

const savedSpecialistSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    doctor: {
      type: Schema.Types.ObjectId,
      ref: 'Doctor',
      required: true,
    },
  },
  { timestamps: true, collection: 'saved_specialists' },
);

savedSpecialistSchema.index(
  { user: 1, doctor: 1 },
  { unique: true, name: 'unique_saved_specialist' },
);
savedSpecialistSchema.index({ doctor: 1 });

type SavedSpecialist = InferSchemaType<typeof savedSpecialistSchema>;
const SavedSpecialistModel = model<SavedSpecialist>(
  'SavedSpecialist',
  savedSpecialistSchema,
);

const READY_STATE: Record<number, string> = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting',
};

async function connectDatabase(): Promise<void> {
  if (!env.MONGODB_URI) {
    return;
  }

  await mongoose.connect(env.MONGODB_URI);
  console.log('MongoDB connected');
}

async function disconnectDatabase(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

function getDatabaseStatus(): string {
  return READY_STATE[mongoose.connection.readyState] ?? 'unknown';
}

const PASSWORD_MIN_LENGTH = 6;
const PASSWORD_PATHS = new Set([
  '/sign-up/email',
  '/reset-password',
  '/change-password',
]);
const REGISTERABLE_ROLES = new Set(['patient', 'doctor']);

interface AuthRequestBody {
  password?: unknown;
  newPassword?: unknown;
  role?: unknown;
}

function assertPasswordPolicy(password: unknown): void {
  if (typeof password !== 'string') {
    return;
  }

  if (
    password.length < PASSWORD_MIN_LENGTH ||
    !/[a-z]/.test(password) ||
    !/[A-Z]/.test(password)
  ) {
    throw new APIError('BAD_REQUEST', {
      message:
        'Password must be at least 6 characters long and include at least one uppercase and one lowercase letter.',
    });
  }
}

function resolveTrustedOrigins(): string[] {
  const origins = new Set<string>();

  try {
    origins.add(new URL(env.BETTER_AUTH_URL).origin);
  } catch {
    origins.add(env.BETTER_AUTH_URL);
  }

  if (env.CORS_ORIGIN !== '*') {
    for (const origin of env.CORS_ORIGIN.split(',')) {
      const trimmed = origin.trim();
      if (!trimmed) {
        continue;
      }

      try {
        origins.add(new URL(trimmed).origin);
      } catch {
        origins.add(trimmed);
      }
    }
  }

  return [...origins];
}

function createAuth(db: Db, client?: MongoClient) {
  const googleEnabled = Boolean(
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET,
  );

  if (!googleEnabled) {
    console.warn(
      'Google OAuth is disabled: set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to enable it.',
    );
  }

  return betterAuth({
    database: mongodbAdapter(db, { client }),
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    basePath: '/api/auth',
    trustedOrigins: resolveTrustedOrigins(),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: 128,
    },
    ...(googleEnabled
      ? {
          socialProviders: {
            google: {
              clientId: env.GOOGLE_CLIENT_ID!,
              clientSecret: env.GOOGLE_CLIENT_SECRET!,
            },
          },
        }
      : {}),
    user: {
      modelName: 'users',
      additionalFields: {
        role: {
          type: ['patient', 'doctor', 'admin'],
          required: false,
          defaultValue: 'patient',
          input: true,
          returned: true,
        },
        phone: {
          type: 'string',
          required: false,
        },
        dateOfBirth: {
          type: 'date',
          required: false,
        },
        gender: {
          type: ['male', 'female', 'other'],
          required: false,
        },
        address: {
          type: 'string',
          required: false,
        },
        isActive: {
          type: 'boolean',
          required: false,
          defaultValue: true,
          input: false,
          returned: true,
        },
      },
    },
    session: {
      modelName: 'sessions',
    },
    account: {
      modelName: 'accounts',
    },
    verification: {
      modelName: 'verifications',
    },
    plugins: [
      bearer(),
      jwt({
        jwt: {
          expirationTime: env.JWT_EXPIRES_IN,
          definePayload: ({ user }) => ({
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
          }),
        },
      }),
    ],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const body = (ctx.body ?? {}) as AuthRequestBody;

        if (PASSWORD_PATHS.has(ctx.path)) {
          assertPasswordPolicy(
            ctx.path === '/sign-up/email' ? body.password : body.newPassword,
          );
        }

        if (ctx.path === '/sign-up/email' && body.role !== undefined) {
          if (
            typeof body.role !== 'string' ||
            !REGISTERABLE_ROLES.has(body.role)
          ) {
            throw new APIError('FORBIDDEN', {
              message: 'Only patient and doctor accounts can be registered.',
            });
          }
        }

        if (ctx.path === '/update-user' && body.role !== undefined) {
          throw new APIError('FORBIDDEN', {
            message: 'User role cannot be changed.',
          });
        }
      }),
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            const userRecord = user as unknown as Record<string, unknown>;
            const role =
              typeof userRecord.role === 'string' && userRecord.role
                ? userRecord.role
                : 'patient';

            if (role === 'admin') {
              throw new APIError('FORBIDDEN', {
                message: 'Admin accounts cannot be registered publicly.',
              });
            }

            if (!REGISTERABLE_ROLES.has(role)) {
              throw new APIError('BAD_REQUEST', {
                message: 'Role must be either patient or doctor.',
              });
            }

            return { data: { ...user, role } };
          },
        },
        update: {
          before: async (data) => {
            if ('role' in data) {
              throw new APIError('FORBIDDEN', {
                message: 'User role cannot be changed.',
              });
            }

            return { data };
          },
        },
      },
    },
  });
}

type AuthInstance = ReturnType<typeof createAuth>;

let authInstance: AuthInstance | undefined;

function initAuth(db: Db, client?: MongoClient): AuthInstance {
  authInstance = createAuth(db, client);
  return authInstance;
}

function getAuth(): AuthInstance {
  if (!authInstance) {
    throw new Error('Authentication has not been initialized.');
  }
  return authInstance;
}

function isAuthInitialized(): boolean {
  return authInstance !== undefined;
}

type UserRole = 'patient' | 'doctor' | 'admin';

interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

function toUserRole(value: unknown): UserRole | undefined {
  if (value === 'patient' || value === 'doctor' || value === 'admin') {
    return value;
  }
  return undefined;
}

async function getUserFromJwt(token: string): Promise<AuthUser | null> {
  const auth = getAuth();
  const result = await auth.api.verifyJWT({ body: { token } });
  const payload = (result as { payload?: Record<string, unknown> | null } | null)
    ?.payload;

  if (!payload) {
    return null;
  }

  const id =
    typeof payload.sub === 'string'
      ? payload.sub
      : typeof payload.id === 'string'
        ? payload.id
        : undefined;
  const email = typeof payload.email === 'string' ? payload.email : undefined;
  const name = typeof payload.name === 'string' ? payload.name : '';
  const role = toUserRole(payload.role);

  if (!id || !email || !role) {
    return null;
  }

  return { id, email, name, role };
}

async function getUserFromSession(req: Request): Promise<AuthUser | null> {
  const auth = getAuth();
  const session = await auth.api.getSession({
    headers: fromNodeHeaders(req.headers),
  });

  if (!session) {
    return null;
  }

  const { user } = session;
  const role = toUserRole(user.role) ?? 'patient';

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role,
  };
}

async function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  if (!isAuthInitialized()) {
    next(httpError(503, 'Authentication is not configured'));
    return;
  }

  try {
    let user: AuthUser | null = null;
    const authorization = req.headers.authorization;

    if (authorization?.toLowerCase().startsWith('bearer ')) {
      const token = authorization.slice(7).trim();
      if (token) {
        user = await getUserFromJwt(token);
      }
    }

    if (!user) {
      user = await getUserFromSession(req);
    }

    if (!user) {
      next(httpError(401, 'Authentication required'));
      return;
    }

    req.user = user;
    next();
  } catch (error) {
    if (error instanceof Error && error.name === 'APIError') {
      next(httpError(401, 'Invalid or expired authentication token'));
      return;
    }
    next(error);
  }
}

function requireRole(...roles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(httpError(401, 'Authentication required'));
      return;
    }

    if (!roles.includes(req.user.role)) {
      next(httpError(403, 'Insufficient permissions'));
      return;
    }

    next();
  };
}

interface ValidateSchemas {
  body?: ZodType;
  query?: ZodType;
  params?: ZodType;
}

function validate(schemas: ValidateSchemas): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      if (schemas.body) {
        req.body = schemas.body.parse(req.body);
      }
      if (schemas.query) {
        schemas.query.parse(req.query);
      }
      if (schemas.params) {
        schemas.params.parse(req.params);
      }
      next();
    } catch (error) {
      if (error instanceof ZodError) {
        const details = error.issues
          .map((issue) => `${issue.path.join('.') || 'value'}: ${issue.message}`)
          .join('; ');
        next(httpError(400, details));
        return;
      }
      next(error);
    }
  };
}

function notFound(req: Request, _res: Response, next: NextFunction): void {
  next(httpError(404, `Route ${req.method} ${req.originalUrl} not found`));
}

function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const statusCode =
    isHttpError(err) && err.status >= 400 && err.status < 600 ? err.status : 500;

  const message =
    statusCode >= 500
      ? 'Internal server error'
      : err instanceof Error
        ? err.message
        : 'Request failed';

  if (statusCode >= 500) {
    console.error(err);
  }

  res.status(statusCode).json({
    success: false,
    message,
  });
}

function getHealthStatus() {
  return {
    success: true,
    status: 'ok',
    database: getDatabaseStatus(),
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  };
}

function getHealth(_req: Request, res: Response): void {
  res.status(200).json(getHealthStatus());
}

function getCurrentUser(req: Request, res: Response): void {
  res.status(200).json({
    success: true,
    user: req.user,
  });
}

const healthRouter = express.Router();

healthRouter.get('/', getHealth);

const authRouter = express.Router();

authRouter.get('/me', requireAuth, getCurrentUser);

const apiRouter = express.Router();

apiRouter.use('/health', healthRouter);
apiRouter.use('/auth', authRouter);

function createApp(auth?: AuthInstance): Application {
  const app = express();

  app.disable('x-powered-by');

  const allowedOrigins =
    env.CORS_ORIGIN === '*'
      ? true
      : env.CORS_ORIGIN.split(',')
          .map((origin) => origin.trim())
          .filter(Boolean);

  app.use(
    cors({
      origin: allowedOrigins,
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      exposedHeaders: ['set-auth-token', 'set-auth-jwt'],
    }),
  );

  if (auth) {
    app.all('/api/auth/*splat', toNodeHandler(auth));
  }

  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  app.use('/api/v1', apiRouter);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

let server: Server | undefined;
let isShuttingDown = false;

async function startServer(): Promise<void> {
  if (env.MONGODB_URI) {
    await connectDatabase();
  } else if (env.NODE_ENV === 'production') {
    throw new Error('MONGODB_URI is required in production');
  } else {
    console.warn(
      'MONGODB_URI is not set; starting without a database connection.',
    );
  }

  let auth: AuthInstance | undefined;

  if (mongoose.connection.db) {
    auth = initAuth(mongoose.connection.db, mongoose.connection.getClient());
  } else {
    console.warn(
      'MONGODB_URI is not set; authentication routes are disabled.',
    );
  }

  const app = createApp(auth);

  server = app.listen(env.PORT, () => {
    console.log(
      `Server listening on http://localhost:${env.PORT} (${env.NODE_ENV})`,
    );
  });
}

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;

  console.log(`${signal} received; shutting down...`);

  if (server) {
    await new Promise<void>((resolve, reject) => {
      server!.close((error) => (error ? reject(error) : resolve()));
    });
  }

  await disconnectDatabase();
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

startServer().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});
