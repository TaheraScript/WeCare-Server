# WeCare Server

## Overview

WeCare Server is the backend API for the WeCare healthcare platform. It provides authentication, role-based authorization, doctor/specialist profiles, department and specialty management, appointment slot scheduling, patient appointment booking, consultation records, digital prescriptions, analytics, Stripe payments, AI-assisted health guidance, support tickets, and saved specialists.

The entire server implementation is intentionally kept in the root `index.ts` file so the project can be deployed to Vercel as a single Express serverless entrypoint.

- **Production API:** `https://we-care-server-murex.vercel.app`
- **Health check:** `https://we-care-server-murex.vercel.app/api/v1/health`
- **Production frontend:** `https://we-care-gamma-bay.vercel.app`
- **Production CORS origin configured for:** `https://we-care-gamma-bay.vercel.app`


# 🏥 WeCare — Server

**Backend API for WeCare — A Next-Gen Telehealth & Specialist Care Booking Platform**

WeCare Server is the backend application responsible for managing authentication, user roles, specialist profiles, appointment scheduling, patient records, payments, AI health assistant requests, and administrative operations.

It provides secure RESTful APIs for the WeCare client application and uses MongoDB Atlas for data storage.

## 🌐 Live Server

- **Live API:** [https://we-care-gamma-bay.vercel.app/]
- 💻 **Client Repo:** [https://github.com/TaheraScript/WeCare](https://github.com/TaheraScript/WeCare)
- ⚙️ **Server Repo:** [https://github.com/TaheraScript/WeCare-Server](https://github.com/TaheraScript/WeCare-Server)

## ✨ Key Features

### 🔐 Authentication & Authorization

- User registration and login.
- Google authentication integration.
- JWT-based API authentication and verification.
- Role-based access control.
- Separate permissions for Patients, Doctors/Operators, and Administrators.
- Protected API endpoints.
- Admin accounts cannot be created through public registration.

### 👥 User Management

- Create and manage user accounts.
- Retrieve user profiles.
- Update personal information.
- Manage profile images.
- Update user roles through authorized admin operations.
- Suspend and reactivate accounts.

### 🩺 Doctor & Department Management

- Create and manage specialist profiles.
- Retrieve specialist information.
- Manage medical departments.
- Doctor verification and approval.
- Search specialists by department, location, and consultation fee.
- Sorting and server-side pagination.

### 📅 Appointment & Slot Management

- Create, update, and remove consultation slots.
- Retrieve available slots.
- Prevent duplicate consultation slots.
- Book appointments.
- Prevent double booking.
- Manage appointment status.
- Retrieve patient appointments.
- Manage doctor appointment queues.

### 📋 Patient Medical Records

- Access authorized patient medical information.
- Manage consultation notes.
- Create and manage digital prescriptions.
- Track consultation progress.

### 💳 Payment Integration

- Stripe Checkout Session creation.
- Server-side payment verification.
- Stripe webhook signature verification.
- Payment history management.
- Transaction records.
- Appointment confirmation based on verified payment status.

### 📊 Operator Analytics

- Calculate total revenue.
- Generate monthly appointment statistics.
- Calculate average patient ratings per doctor.
- Use MongoDB aggregation pipelines for analytics.

### 🛡️ Admin Management

- Manage users and roles.
- Review doctor applications.
- Approve or reject doctor verification requests.
- Manage doctor verification status.
- Monitor appointments.
- View revenue and platform statistics.
- Audit payment transactions.

### 🤖 AI Health Assistant

- Receive symptom-related requests.
- Generate preliminary health guidance.
- Suggest relevant medical departments or specialists.
- Integrate with an AI SDK through server-side API requests.
- Keep AI credentials secure on the backend.

### 🎯 Additional Features

- Contact and support ticket management.
- Saved specialists.
- Consultation invoice data.
- Centralized error handling.
- Request validation.
- API security and authorization.

## 🛠️ Technology Stack

| Category | Technologies |
|---|---|
| Runtime | Node.js |
| Backend Framework | Express.js |
| Language | TypeScript |
| Database | MongoDB Atlas |
| Authentication | Better Auth / JWT verification |
| Payment Gateway | Stripe Payment API |
| AI Integration | Gemini / Vercel AI SDK / OpenAI / Anthropic |
| API Architecture | RESTful API |
| Deployment | Vercel |

## 📦 Dependencies

Main dependencies may include:

- `express`
- `typescript`
- `tsx`
- `mongodb` or `mongoose`
- `better-auth`
- `jsonwebtoken` or the JWT verification package used by the authentication configuration
- `stripe`
- `cors`
- `dotenv`
- `zod`
- `bcrypt` or the password-hashing implementation used by the authentication library

Additional packages may be included according to the actual implementation.

## 🚀 Installation & Setup

### 1️⃣ Clone the Repository

```bash
git clone YOUR_SERVER_REPOSITORY_URL
```

### 2️⃣ Navigate to the Project Directory

```bash
cd WeCare-Server
```

### 3️⃣ Install Dependencies

```bash
npm install
```

### 4️⃣ Configure Environment Variables

Create a `.env` file in the project root.

```env
PORT=5000
NODE_ENV=development

MONGODB_URI=YOUR_MONGODB_ATLAS_CONNECTION_STRING
DATABASE_NAME=wecare

CLIENT_URL=http://localhost:3000

STRIPE_SECRET_KEY=YOUR_STRIPE_SECRET_KEY
STRIPE_WEBHOOK_SECRET=YOUR_STRIPE_WEBHOOK_SECRET

AI_API_KEY=YOUR_AI_PROVIDER_API_KEY
```

Add the actual Better Auth and JWT verification configuration required by your implementation, such as the appropriate secret, issuer, audience, or JWKS settings.

Never commit `.env` files or expose private credentials.

### 5️⃣ Run the Development Server

```bash
npm run dev
```

The backend server should start at:

```text
http://localhost:5000
```

### 6️⃣ Build for Production

```bash
npm run build
```

### 7️⃣ Start Production Server

```bash
npm start
```

## 🔑 Demo Credentials

Use these demo accounts to test the API and role-based functionality.

| Role | Email | Password |
|---|---|---|
| Admin | [Admin Email] | [Admin Password] |
| Doctor / Operator | [Doctor Email] | [Doctor Password] |
| Patient | [Patient Email] | [Patient Password] |

*Replace placeholders with dedicated demo credentials. Do not publish private production credentials.*

## 🔗 API Endpoints

The following is an example API structure. Update endpoint names and methods to match your actual implementation.

### 🔐 Authentication & Users

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/auth/register` | Register a user |
| POST | `/api/auth/login` | User login |
| GET | `/api/users/me` | Get current user |
| PATCH | `/api/users/profile` | Update profile |
| GET | `/api/users` | Get users (Admin) |

### 🩺 Doctors & Departments

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/doctors` | Get all specialists |
| GET | `/api/doctors/:id` | Get specialist details |
| POST | `/api/doctors` | Create specialist profile |
| PATCH | `/api/doctors/:id` | Update specialist profile |
| GET | `/api/departments` | Get departments |
| POST | `/api/departments` | Create department (Admin) |

### 📅 Consultation Slots

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/slots` | Create consultation slot |
| GET | `/api/slots` | Get available slots |
| PATCH | `/api/slots/:id` | Update slot |
| DELETE | `/api/slots/:id` | Delete slot |

### 📋 Appointments

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/appointments` | Book appointment |
| GET | `/api/appointments` | Get appointments |
| GET | `/api/appointments/:id` | Get appointment details |
| PATCH | `/api/appointments/:id` | Update appointment |
| PATCH | `/api/appointments/:id/cancel` | Cancel eligible appointment |

### 💳 Payments

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/payments/create-checkout-session` | Create Stripe Checkout Session |
| POST | `/api/payments/webhook` | Handle Stripe webhook events |
| GET | `/api/payments/history` | Get payment history |

### 📊 Operator Analytics

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/analytics/operator` | Get operator analytics |

### 🛡️ Admin

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/admin/users` | Manage users |
| GET | `/api/admin/doctors` | Review doctor applications |
| PATCH | `/api/admin/doctors/:id/verify` | Update verification status |
| GET | `/api/admin/analytics` | Get platform analytics |
| GET | `/api/admin/transactions` | View transactions |

### 🤖 AI Health Assistant

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/ai/assistant` | Generate preliminary health guidance |

### 📩 Contact & Support

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/contact` | Submit support request |
| GET | `/api/admin/support-tickets` | Manage support tickets |

*These endpoints are documentation examples, not a claim that every route has already been implemented.*

## 🗄️ Database Collections

The application may use the following MongoDB collections:

| Collection | Purpose |
|---|---|
| `users` | User accounts and roles |
| `doctors` | Specialist profiles and verification |
| `departments` | Medical departments |
| `slots` | Consultation availability |
| `appointments` | Patient appointment records |
| `payments` | Payment and transaction records |
| `prescriptions` | Digital prescriptions |
| `consultationNotes` | Consultation records |
| `supportTickets` | Contact and support requests |
| `savedSpecialists` | Patient's saved specialists |

## ⚙️ Important Backend Challenges

### 1️⃣ Operator Analytics

**Endpoint:** `GET /api/analytics/operator`

Use MongoDB aggregation pipelines with:

- `$match`
- `$group`
- `$project`

The endpoint should calculate:

- Total revenue.
- Monthly appointment volume.
- Average patient ratings per doctor.

### 2️⃣ Slot Collision & Double Booking Prevention

Before confirming an appointment:

- Verify the doctor ID.
- Verify the consultation date and time.
- Check whether the slot is already booked.
- Reject conflicting bookings.
- Use appropriate database constraints or transactions to handle concurrent booking requests safely.

### 3️⃣ JWT Role-Based Middleware

Protect the following API groups:

- `/api/appointments`
- `/api/slots`
- `/api/admin/*`

The middleware must:

- Validate the authentication token.
- Identify the authenticated user.
- Check the user's role.
- Return `401 Unauthorized` for unauthenticated requests.
- Return `403 Forbidden` for unauthorized roles.

### 4️⃣ Compound Doctor Search

The doctor search API should support:

- Department filtering.
- Minimum consultation fee.
- Maximum consultation fee.
- Location filtering.
- Sorting.
- Server-side pagination using `.skip()` and `.limit()`.

## 🔒 Security

- Store secrets in environment variables.
- Validate all incoming requests.
- Verify JWTs on protected endpoints.
- Enforce role-based permissions.
- Prevent unauthorized access to patient records.
- Verify Stripe webhook signatures.
- Never trust client-side payment status.
- Handle errors consistently.
- Prevent duplicate bookings and slot conflicts.
- Keep AI provider API keys on the server.

## 🧪 Testing

Test the following before deployment:

- Authentication and authorization.
- Role-based API access.
- Doctor search and filtering.
- Slot creation and availability.
- Appointment booking and cancellation.
- Double booking prevention.
- Stripe payment and webhook verification.
- Operator analytics.
- Admin operations.
- AI assistant API.
- Input validation and error handling.

## 🚀 Deployment

The backend API is designed to be deployed on **Vercel**.

**Before Deployment:**

1. Configure MongoDB Atlas.
2. Add production environment variables.
3. Configure the frontend origin in CORS.
4. Configure authentication and JWT verification.
5. Configure Stripe webhook URL and signing secret.
6. Configure AI provider credentials.
7. Test all production API endpoints.
8. Verify database connectivity and deployment logs.

## 👩‍💻 Author

**Tahera Akter**

- GitHub: [TaheraScript](https://github.com/TaheraScript)
- LinkedIn: [Tahera Akter](https://www.linkedin.com/in/taherascript/)
- Portfolio: [Visit Portfolio](https://portfolio-tahera-akter.vercel.app/)

---

**🏥 WeCare — Making Healthcare More Accessible.**


## Test Credentials

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin1@gmail.com` | `Ab123456` |
| Doctor / Operator | `operator1@gmail.com` | `Ab123456` |
| Patient | `patient1@gmail.com` | `Ab123456` |

The operator account has a verified Cardiology doctor profile with upcoming consultation slots. Admin accounts cannot be created through public registration; use the seeded admin account above.

## Technologies

- **Runtime:** Node.js 18+ (ES Modules)
- **Framework:** Express 5
- **Language:** TypeScript 7
- **Database:** MongoDB Atlas with Mongoose 9 and the official MongoDB driver
- **Authentication:** Better Auth with the MongoDB adapter, JWT plugin, and email/password + optional Google OAuth
- **Validation:** Zod
- **Image uploads:** Multer + ImgBB
- **Payments:** Stripe Checkout Sessions and signed webhooks
- **AI Health Assistant:** OpenAI SDK (`OPENAI_API_KEY`, `OPENAI_MODEL`, optional `OPENAI_BASE_URL`)
- **Deployment:** Vercel Node.js serverless function (`@vercel/node`)

## Project Structure

```text
.
|-- index.ts          # Complete Express application, models, routes, middleware, and auth
|-- vercel.json       # Vercel Node.js build and routing configuration
|-- package.json      # Scripts and dependencies
|-- tsconfig.json     # TypeScript compiler configuration
|-- .env.example      # Documented environment variable template
|-- .gitignore        # Ignores .env, dependencies, build output, and .vercel
`-- README.md
```

`index.ts` exports the Express app with `export default app`, which is required for Vercel's serverless runtime. Database and Better Auth initialization run lazily on the first request, and local execution still listens on port `5000` by default.

## Local Setup

### Prerequisites

- Node.js 18 or later
- npm
- A MongoDB Atlas cluster (or a local MongoDB replica set for development)
- Optional service credentials for Google OAuth, ImgBB, Stripe, and OpenAI

### Installation

```bash
npm install
```

If your environment is configured with `NODE_ENV=production` / `omit=dev`, install development tools explicitly:

```bash
npm install --include=dev
```

### Environment Variables

Copy `.env.example` to `.env` and fill in the values:

```bash
cp .env.example .env
```

Never commit `.env` or real credentials. `.env` and `.env.*` are ignored; only `.env.example` is tracked.

### Run Locally

```bash
npm run dev
```

The server starts at `http://localhost:5000`.

```bash
npm run typecheck
npm run build
npm start
```

Verify the running server:

```bash
curl http://localhost:5000/api/v1/health
```

With a connected database, the response includes:

```json
{
  "success": true,
  "status": "ok",
  "database": "connected",
  "uptime": 1.23,
  "timestamp": "2026-01-01T00:00:00.000Z"
}
```

## Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `NODE_ENV` | No | `development` or `production`. Vercel sets this automatically in production. |
| `PORT` | No | Local listening port. Defaults to `5000`. Vercel ignores this value. |
| `MONGODB_URI` | Yes for database-backed features | MongoDB Atlas connection string, for example `mongodb+srv://<user>:<password>@<cluster>.mongodb.net/we-care?retryWrites=true&w=majority`. Required for authentication and all database routes. |
| `CORS_ORIGIN` | Recommended | Comma-separated list of allowed browser origins. Local example: `http://localhost:3000`. Production: `https://we-care-gamma-bay.vercel.app`. Avoid `*` when cookies/credentials are used. |
| `BETTER_AUTH_SECRET` | Yes | Random secret of at least 32 characters used by Better Auth. Store as an encrypted Vercel secret in production. |
| `BETTER_AUTH_URL` | Yes | Public base URL of this API. Local: `http://localhost:5000`. Production: `https://we-care-server-murex.vercel.app`. |
| `GOOGLE_CLIENT_ID` | Optional | Google OAuth client ID. Must be set together with `GOOGLE_CLIENT_SECRET`. |
| `GOOGLE_CLIENT_SECRET` | Optional | Google OAuth client secret. In Google Cloud Console, set the authorized redirect URI to `https://we-care-server-murex.vercel.app/api/auth/callback/google` for production. |
| `JWT_EXPIRES_IN` | No | JWT lifetime, defaults to `7d`. |
| `IMGBB_API_KEY` | Optional | ImgBB API key used by profile image upload endpoints. |
| `STRIPE_SECRET_KEY` | Optional | Stripe secret key. Use `sk_test_...` in test/sandbox mode or `sk_live_...` only for live production payments. Never expose it to the frontend. |
| `STRIPE_WEBHOOK_SECRET` | Required for payment webhooks | Stripe signing secret (`whsec_...`) used to verify webhook signatures. Must match the endpoint/environment that sends the events. |
| `STRIPE_CURRENCY` | No | Three-letter ISO currency code, defaults to `usd`. |
| `STRIPE_SUCCESS_URL` | Recommended | Frontend success URL containing `{CHECKOUT_SESSION_ID}`, e.g. `https://we-care-gamma-bay.vercel.app/payment/success?session_id={CHECKOUT_SESSION_ID}`. |
| `STRIPE_CANCEL_URL` | Recommended | Frontend cancel URL, e.g. `https://we-care-gamma-bay.vercel.app/payment/cancel`. |
| `OPENAI_API_KEY` | Optional | OpenAI or compatible provider API key for the AI Health Assistant. Keep server-side only. |
| `OPENAI_MODEL` | No | Model name, defaults to `gpt-4o-mini`. |
| `OPENAI_BASE_URL` | Optional | Override API base URL for compatible providers. Leave empty for OpenAI. |

### Test-only overrides

The test suite can use mock services through `IMGBB_API_URL`, `STRIPE_API_HOST`, `STRIPE_API_PORT`, and `STRIPE_API_PROTOCOL`. Do not set mock hosts or keys in Vercel production.

## API Information

### Base Paths

- Primary API prefix: `/api/v1`
- Compatibility aliases without `/v1` are also mounted for the main routers, e.g. `/api/doctors`, `/api/appointments`, `/api/slots`, `/api/payments`, `/api/admin`.
- Auth routes: `/api/auth/*` (Better Auth)
- Health: `GET /api/v1/health`

### Response Format

Success responses generally use `{ "success": true, ... }`; errors use `{ "success": false, "message": "..." }`.

Common status codes: `200`/`201` success, `400` validation, `401` unauthenticated, `403` wrong role or ownership, `404` not found, `409` conflicts and already-booked/cancelled state, `502` AI provider failure, `503` feature not configured.

### Roles and Authorization

- `patient`: books appointments, manages own profile, views own appointments/payments/consultations/prescriptions, saves specialists.
- `operator`: manages own doctor profile and slots, manages appointment progression, creates consultation notes/prescriptions, views operator analytics.
- `admin`: verifies doctors, manages users/departments/specialties, inspects payments, supports global analytics and support tickets.

Public registration allows `patient` and `operator`; public `admin` registration is blocked. Better Auth issues session cookies and JWTs (`GET /api/auth/token`); protected endpoints accept `Authorization: Bearer <jwt>` or a session cookie.

### Endpoint Reference

#### Health and Auth

| Method | Endpoint | Access | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/health` | Public | API and database health status |
| `ALL` | `/api/auth/*` | Public/config-dependent | Better Auth endpoints (sign up, sign in, session, OAuth, etc.) |
| `GET` | `/api/auth/token` | Authenticated session | Issue a Better Auth JWT |
| `GET` | `/api/v1/auth/me` | Authenticated | Current user details |

#### Profile

| Method | Endpoint | Access | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/profile` | Authenticated | Get own profile |
| `PATCH` | `/api/v1/profile` | Authenticated | Update own profile fields |
| `POST` | `/api/v1/profile/image` | Authenticated | Upload profile image (`image` multipart field) |
| `GET` | `/api/v1/profile/:userId` | Self or admin | Get a user profile |
| `PATCH` | `/api/v1/profile/:userId` | Self or admin | Update a user profile |
| `POST` | `/api/v1/profile/:userId/image` | Self or admin | Upload a user profile image |

#### Doctors, Specialists, Departments, Specialties

| Method | Endpoint | Access | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/doctors` | Public | List doctors |
| `GET` | `/api/v1/doctors/search` | Public | Compound search: department, specialty, condition, location, fee range, sorting, pagination |
| `GET` | `/api/v1/doctors/featured` | Public | Featured verified specialists |
| `GET` | `/api/v1/doctors/:id` | Public | Doctor details |
| `GET` | `/api/v1/doctors/me` | Operator/admin | Own doctor profile |
| `POST` | `/api/v1/doctors/me` | Operator | Create own doctor profile |
| `PATCH` / `PUT` | `/api/v1/doctors/me` | Operator | Update/upsert own doctor profile |
| `PATCH` | `/api/v1/doctors/:id` | Owner or admin | Update doctor profile |
| `PATCH` | `/api/v1/doctors/:id/verify` | Admin | Verify doctor |
| `GET` | `/api/v1/specialists` | Public | Alias of `/api/v1/doctors` |
| `GET` | `/api/v1/departments` | Public | List departments |
| `GET` | `/api/v1/departments/:id` | Public | Department details |
| `GET` | `/api/v1/specialties` | Public | List active specialties |

#### Slots

| Method | Endpoint | Access | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/slots` | Authenticated | List available slots (filters supported) |
| `GET` | `/api/slots/me` | Operator/admin | List slots for logged-in operator's doctor profile |
| `POST` | `/api/slots` | Operator/admin | Create slot; doctor is always derived from session |
| `GET` | `/api/slots/:id` | Authenticated | Slot details |
| `PATCH` | `/api/slots/:id` | Operator/admin owner | Update slot |
| `DELETE` | `/api/slots/:id` | Operator/admin owner | Delete slot |

Overlapping or duplicate slots are rejected. Slot dates use `YYYY-MM-DD`, times use `HH:mm`, and `endTime` must be later than `startTime`.

#### Appointments

| Method | Endpoint | Access | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/appointments` | Patient | Book an available slot (atomic double-booking protection) |
| `GET` | `/api/appointments` | Authenticated | List appointments scoped by role |
| `GET` | `/api/appointments/upcoming` | Authenticated | Upcoming appointments |
| `GET` | `/api/appointments/completed` | Authenticated | Completed appointments |
| `GET` | `/api/appointments/queue` | Operator | Operator appointment queue |
| `GET` | `/api/appointments/:id` | Owner/related party/admin | Appointment details |
| `PATCH` | `/api/appointments/:id` | Authorized | Update appointment fields |
| `PATCH` | `/api/appointments/:id/status` | Operator/admin | Progress status (`pending` -> `confirmed` -> `in_progress` -> `completed`) |
| `PATCH` / `POST` | `/api/appointments/:id/cancel` | Patient owner | Cancel eligible pending/confirmed appointment |
| `DELETE` | `/api/appointments/:id` | Admin | Delete appointment |

`/api/v1/appointments` exposes the same routes.

#### Consultation Records and Prescriptions

| Method | Endpoint | Access | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/consultations` | Authenticated | List accessible consultation notes |
| `POST` | `/api/v1/consultations` | Operator | Create consultation note for an appointment |
| `GET` | `/api/v1/consultations/:id` | Patient owner/doctor/admin | View note |
| `GET` | `/api/v1/consultations/:id/download` | Patient owner/doctor/admin | Download note as text attachment |
| `PATCH` / `DELETE` | `/api/v1/consultations/:id` | Operator/admin | Update/delete note |
| `GET` | `/api/v1/prescriptions` | Authenticated | List accessible prescriptions |
| `POST` | `/api/v1/prescriptions` | Operator | Create digital prescription |
| `GET` | `/api/v1/prescriptions/:id` | Patient owner/doctor/admin | View prescription |
| `PATCH` / `DELETE` | `/api/v1/prescriptions/:id` | Operator/admin | Update/delete prescription |
| `GET` | `/api/v1/patients/:patientId/history` | Operator/patient/admin | Patient history and symptom logs |

#### Analytics

| Method | Endpoint | Access | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/analytics/operator` | Operator | Operator revenue, monthly appointment volume, and patient ratings per doctor |
| `GET` | `/api/admin/analytics` | Admin | Global analytics: revenue, users, active appointments, top specialties |
| `GET` | `/api/admin/analytics/global` | Admin | Alias of global analytics |
| `GET` | `/api/admin/transactions` | Admin | Transaction audit |
| `GET` | `/api/admin/payments` | Admin | Payment audit listing |
| `GET` | `/api/admin/payments/:paymentId` | Admin | Inspect payment record |
| `GET` | `/api/admin/payments/:paymentId/receipt` | Admin | Payment receipt |

#### Payments and Stripe

| Method | Endpoint | Access | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/payments/create-checkout-session` | Patient | Create/reuse Stripe Checkout Session for an appointment |
| `POST` | `/api/payments/checkout-session` | Patient | Alias |
| `POST` | `/api/payments/checkout` | Patient | Alias |
| `POST` | `/api/payments/initiate` | Patient | Alias |
| `GET` | `/api/payments` | Authenticated | Payment history scoped by role |
| `GET` | `/api/payments/history` / `/api/payments/me` | Authenticated | Payment history aliases |
| `GET` | `/api/payments/appointment/:appointmentId` | Patient/admin | Payment for an appointment |
| `GET` | `/api/payments/:id` | Patient owner/admin | Payment details |
| `GET` | `/api/payments/:id/receipt` | Patient owner/admin | Receipt for a successful payment |
| `POST` | `/api/payments/webhook` | Stripe signature | Stripe webhook endpoint |
| `POST` | `/api/payments/stripe/webhook` | Stripe signature | Webhook alias |
| `POST` | `/api/webhooks/stripe` | Stripe signature | Webhook alias |
| `POST` | `/api/v1/payments/webhook` | Stripe signature | Webhook alias |

Payment amounts, currency, and status are derived server-side from the appointment. Payment status is updated only by verified Stripe webhooks. Duplicate webhook deliveries are idempotent.

#### Admin Management

Admin routes require an authenticated `admin` and are mounted under `/api/admin`.

- Departments and specialties: `GET/POST/PATCH/DELETE /api/admin/departments`, `GET/POST/PATCH/DELETE /api/admin/specialties`
- Doctor verification: `GET /api/admin/doctor-applications`, `GET /api/admin/doctors/applications`, `PATCH /api/admin/doctors/:doctorId/approve`, `PATCH /api/admin/doctors/:doctorId/reject`, `PATCH /api/admin/doctors/:doctorId/toggle-verification`, `PATCH /api/admin/doctors/:doctorId/verify`
- Users: `GET /api/admin/users`, `GET /api/admin/users/:userId`, `PATCH /api/admin/users/:userId`, `PATCH /api/admin/users/:userId/role`, `PATCH /api/admin/users/:userId/suspend`, `PATCH /api/admin/users/:userId/reactivate`, `PATCH /api/admin/users/:userId/status`, plus profile/image admin routes
- Support tickets: `GET /api/admin/support-tickets`, `GET /api/admin/support-tickets/:id`, `PATCH /api/admin/support-tickets/:id`, `DELETE /api/admin/support-tickets/:id` (and `/api/admin/support` aliases)

#### AI Health Assistant

| Method | Endpoint | Access | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/ai/health-assistant` | Public | Symptoms/question -> preliminary guidance + recommended department/specialist |
| `POST` | `/api/ai/chat` | Public | Alias |
| `POST` | `/api/ai/health-guidance` | Public | Alias |

The assistant does not provide a medical diagnosis or emergency treatment. Every response includes a medical disclaimer and `isMedicalDiagnosis: false`. Provider failures return a safe `502`; missing configuration returns `503` without exposing keys.

#### Support and Saved Specialists

| Method | Endpoint | Access | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/support` or `/api/contact` | Public | Submit support ticket |
| `GET` | `/api/v1/saved-specialists` | Patient | List own saved specialists |
| `POST` | `/api/v1/saved-specialists` | Patient | Save a specialist (no duplicates) |
| `DELETE` | `/api/v1/saved-specialists/doctor/:doctorId` | Patient | Remove saved specialist by doctor |
| `DELETE` | `/api/v1/saved-specialists/:id` | Patient owner | Remove saved specialist |

## Deployment on Vercel

### How the Entrypoint Works

- `vercel.json` builds the root `index.ts` with `@vercel/node` and routes all paths to it.
- `index.ts` ends with `export default app`.
- Database and Better Auth initialization are lazy so serverless cold starts work without top-level await.
- Local runs use `app.listen(...)` only when `index.ts` is executed directly; importing the module for Vercel does not start a separate listener.
- Express is configured with `trust proxy` for Vercel's reverse proxy.

### 1. Link and Deploy

From the project root, with the Vercel CLI installed and authenticated:

```bash
vercel link
vercel env add MONGODB_URI --environment production
vercel env add BETTER_AUTH_SECRET --environment production
vercel env add GOOGLE_CLIENT_ID --environment production
vercel env add GOOGLE_CLIENT_SECRET --environment production
vercel env add IMGBB_API_KEY --environment production
vercel env add STRIPE_SECRET_KEY --environment production
vercel env add STRIPE_WEBHOOK_SECRET --environment production
vercel env add OPENAI_API_KEY --environment production
vercel --prod
```

The CLI prompts for values when adding secrets; never paste real credentials into source files or commit them. The project's `vercel.json` keeps the Node entrypoint/routing configuration explicit.

Production credentials such as `MONGODB_URI` and `BETTER_AUTH_SECRET` are stored as encrypted Vercel Secrets. Non-secret production configuration currently includes `BETTER_AUTH_URL`, `CORS_ORIGIN`, `JWT_EXPIRES_IN`, `STRIPE_CURRENCY`, `STRIPE_SUCCESS_URL`, `STRIPE_CANCEL_URL`, and `OPENAI_MODEL`. Set any remaining credential variables above in the Vercel dashboard or with the CLI before enabling Google OAuth, ImgBB uploads, Stripe payments/webhooks, or AI features.

Useful production values:

```text
BETTER_AUTH_URL=https://we-care-server-murex.vercel.app
CORS_ORIGIN=https://we-care-gamma-bay.vercel.app
JWT_EXPIRES_IN=7d
STRIPE_CURRENCY=usd
STRIPE_SUCCESS_URL=https://we-care-gamma-bay.vercel.app/payment/success?session_id={CHECKOUT_SESSION_ID}
STRIPE_CANCEL_URL=https://we-care-gamma-bay.vercel.app/payment/cancel
OPENAI_MODEL=gpt-4o-mini
```

If the production domain changes, update `BETTER_AUTH_URL`, `CORS_ORIGIN`, the Google redirect URI, and the Stripe webhook URL accordingly.

### 2. MongoDB Atlas Setup

1. Create a MongoDB Atlas cluster and database (for example `we-care`).
2. Under **Database Access**, create a database user with read/write access to that database. Do not use a personal Atlas login as the application user.
3. Under **Network Access**, allow Vercel's outbound connections. Serverless functions can use variable egress IPs; for a simple deployment allow `0.0.0.0/0` with a strong app database password, or use Vercel Secure Compute/static IPs and restrict Atlas to those IPs if available on your plan.
4. Copy the Atlas SRV connection string into Vercel as `MONGODB_URI` (production scope) and into local `.env` for development. Keep `retryWrites=true&w=majority` and use a dedicated database name.
5. The server configures bounded connection timeouts, a small production pool, and idle connection cleanup for serverless use. Check `/api/v1/health`; `database` should be `"connected"` once `MONGODB_URI` is present and network access is allowed.

### 3. Frontend CORS

Set `CORS_ORIGIN` to the frontend's browser origin. Multiple origins can be comma-separated:

```text
CORS_ORIGIN=https://we-care-gamma-bay.vercel.app
```

For local development, use `http://localhost:3000`. Cookies are enabled on CORS responses, so avoid wildcard origins in production.

### 4. Google OAuth

If enabling Google sign-in, create an OAuth client in Google Cloud Console and authorize the redirect URI:

```text
https://we-care-server-murex.vercel.app/api/auth/callback/google
```

Set both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in Vercel production. If both are omitted, Google sign-in is disabled cleanly.

### 5. Stripe Webhook and Test/Production Settings

1. Create a Stripe webhook endpoint in the Stripe Dashboard for `https://we-care-server-murex.vercel.app/api/payments/webhook` (aliases: `/api/payments/stripe/webhook`, `/api/webhooks/stripe`, `/api/v1/payments/webhook`).
2. Subscribe to at least `checkout.session.completed`, `payment_intent.payment_failed`, and `checkout.session.expired`.
3. Copy the endpoint signing secret to `STRIPE_WEBHOOK_SECRET` in the matching Vercel environment.
4. Use Stripe **test mode** keys (`sk_test_...` and the test webhook secret) for test/sandbox deployments. Switch to live keys only when ready for real payments.
5. Set `STRIPE_SUCCESS_URL` and `STRIPE_CANCEL_URL` to real frontend routes. The server verifies raw webhook signatures and is idempotent for duplicate events.
6. For local testing, the Stripe CLI can forward events:

```bash
stripe listen --forward-to localhost:5000/api/payments/webhook
```

Never put Stripe secret keys, webhook secrets, or other credentials in frontend code or Git.

### 6. Post-Deploy Verification

```bash
vercel curl https://we-care-server-murex.vercel.app/api/v1/health
curl https://we-care-server-murex.vercel.app/api/v1/health
```

Expected when fully configured: HTTP 200 with `{"success":true,"status":"ok","database":"connected",...}`. If the public request redirects to Vercel login, disable Vercel Authentication/Deployment Protection for public API access. If `/api/v1/health` returns database `"disconnected"`, add `MONGODB_URI` to Vercel production and redeploy, then verify Atlas network access.

## Quality Checks

```bash
npm run typecheck
npm run build
curl http://localhost:5000/api/v1/health
```

The backend has been exercised across authentication and role authorization, profiles and doctor management, compound search/filtering/sorting/pagination, slot and double-booking prevention, appointment lifecycle, operator/admin analytics, Stripe checkout and webhook verification, AI/support endpoints, validation, error handling, and ownership restrictions.
