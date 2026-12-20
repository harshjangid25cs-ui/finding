# 🎓 Finding — Campus Anonymous Story & Real-Time Connection Platform

> A full-stack, real-time campus social platform where students can anonymously share stories, discover peers across specific colleges and branches, request interactions, and chat privately in real time — protected by verified campus credentials and admin moderation.

---

## 📑 Table of Contents

- [Overview](#-overview)
- [Tech Stack](#-tech-stack)
- [System Architecture](#-system-architecture)
- [Key Features](#-key-features)
- [Project Directory Structure](#-project-directory-structure)
- [Database Schema (Prisma + PostgreSQL / Supabase)](#-database-schema)
- [API Reference](#-api-reference)
- [Real-Time WebSocket Engine](#-real-time-websocket-engine)
- [Getting Started & Installation](#-getting-started--installation)
- [Environment Configuration](#-environment-configuration)
- [Admin Panel Guide](#-admin-panel-guide)

---

## 🌟 Overview

**Finding** provides a safe, engaging campus community for college students:
1. **Anonymous Identity**: Students pick a mystery story name (e.g. `@QuantumCat`, `@SilentObserver`) while public profile pictures are cute, animated sliding Meme Cat GIFs.
2. **Private Real-Name ID Verification**: Real names and captured college ID cards are strictly encrypted and accessible **only to Staff Admins** for badge verification.
3. **Live Campus Feed**: Filter confessions by 4 designated colleges (*Arya OLD, Arya MAIN, JEC, Shankara*) or view all campuses.
4. **Interactive 1-on-1 Chat**: When a student clicks *INTERACT* on a story, the author can accept or decline in real-time. Upon acceptance, an end-to-end private chat room is unlocked with real-time socket updates.
5. **Admin Moderation Portal**: Staff can moderate confessions, review student ID submissions, audit reported content, manage staff accounts, and broadcast campus announcements.

---

## 🛠️ Tech Stack

### 🖥️ Frontend
- **Framework**: React 18 + TypeScript
- **Build Tool**: Vite
- **Styling**: Tailwind CSS + Neumorphic & Glassmorphism design tokens
- **Icons**: Lucide React
- **Media & Scanning**: HTML5 Canvas + MediaDevices Stream API for live ID card scanning
- **State Management**: React Context + Custom Reducer Store (`AppContext`, `useAppStore`, `useUser`)

### ⚙️ Backend
- **Runtime**: Node.js (v18+ / v20+)
- **Framework**: Express (TypeScript)
- **Database ORM**: Prisma ORM
- **Database**: Supabase / PostgreSQL (with local in-memory fallback for offline development)
- **Real-Time Engine**: WebSockets (`ws`) with SignalR protocol negotiation (`/hubs/chat`)
- **Authentication**: JSON Web Tokens (JWT) + `bcryptjs` password hashing

---

## 🏗️ System Architecture

```
                                  ┌───────────────────────────────┐
                                  │      Vite React Client        │
                                  │   (Port 5173 / 5174)          │
                                  └───────┬───────────────▲───────┘
                                          │               │
                            HTTP / REST   │               │  WebSocket (/hubs/chat)
                            JSON Payloads │               │  Instant Push Events
                                          ▼               │
                                  ┌───────────────────────┴───────┐
                                  │   Node.js + Express API       │
                                  │   (Port 5000)                 │
                                  └───────┬───────────────────────┘
                                          │
                                          │  Prisma ORM
                                          ▼
                                  ┌───────────────────────────────┐
                                  │      PostgreSQL / Supabase    │
                                  │      (14 Dynamic Tables)      │
                                  └───────────────────────────────┘
```

---

## ✨ Key Features

### 1. 🛡️ Smart Multi-Step Onboarding & Verification
- **Step 1**: Choose your anonymous Story/Secret Name and gender.
- **Step 2**: Enter real details (*College, Semester 1-8, Branch, Section, Mobile, Email, Password*) and select **at least 5 Compulsory Campus Interests**.
  - **Email OTP Verification**: Real-time 6-digit cryptographic verification code with a 60s cooldown timer and 15-minute expiration.
- **Step 3 (Semesters 2–8)**: Camera scanner to capture your College Student ID card. Captured images are private and viewable only by admins for verification badges.

### 2. 📰 Live Campus Feed & Search
- Filter stories by campus:
  - `All Colleges`
  - `Arya (OLD), kukas`
  - `Arya (MAIN), kukas`
  - `JEC, kukas`
  - `Shankara, kukas`
- **Instant Search Bar**: Search users by real name, secret name, and college.
- **Story Visibility Control**:
  - **Public Posts**: Visible to all campus users.
  - **Private / Tagged Posts**: Visible strictly to the post author, the specifically tagged student, and admins.
- **Author Identity**: Displays the author's chosen mystery name with custom meme cat GIFs.

### 3. 💬 Real-Time Chat & Connection Handshake
- **No Self-Interactions**: You cannot interact with your own story (displays `✨ Your Story`).
- **Connection Approval**: When User 2 accepts User 1's request, both users receive instant WebSocket push events without needing to refresh.
- **Deduplication Engine**: Chat messages sent optimistically are reconciled against server acknowledgments to prevent duplicate message bubbles.

### 4. 🐱 Animated Meme Cat Avatars
- Public profile pictures feature animated, sliding Meme Cat GIFs.
- Users can click **"🎲 Shuffle Cat GIF"** on their profile to cycle through meme cat avatars.

### 5. 👑 Comprehensive Admin Control Panel
- Accessible at `/admin/login` (Default: `admin` / `admin`).
- **Verification Desk**: View captured student ID photos side-by-side with student records to approve or reject verification badges.
- **Story Moderation**: Pin, flag, hide, or restore public confessions.
- **User Ban & Role Management**: Suspend malicious accounts or promote moderators.

---

## 📁 Project Directory Structure

```
C:\Himanshu\
├── backend/
│   ├── prisma/
│   │   └── schema.prisma          # Complete 14-table database schema
│   ├── src/
│   │   ├── middleware/
│   │   │   └── auth.ts            # JWT authentication & admin authorization guards
│   │   ├── routes/
│   │   │   ├── admin.routes.ts    # Admin statistics, verifications & moderation APIs
│   │   │   ├── auth.routes.ts     # Registration, login & email OTP endpoints
│   │   │   ├── chatroom.routes.ts # Chatroom creation & message retrieval
│   │   │   ├── confession.routes.ts # Feed queries, user search & post creation
│   │   │   ├── interaction.routes.ts # Connect requests, approval & decline
│   │   │   ├── notification.routes.ts
│   │   │   ├── payment.routes.ts
│   │   │   ├── profile.routes.ts
│   │   │   └── verification.routes.ts
│   │   ├── websocket/
│   │   │   └── chatHub.ts         # Real-time WebSocket server & SignalR negotiation
│   │   ├── index.ts               # Express entrypoint & server bootstrap
│   │   ├── prisma.ts              # Prisma client & in-memory resilience store
│   │   └── seed.ts                # Initial demo data seeder
│   ├── .env                       # Backend environment variables
│   ├── package.json
│   └── tsconfig.json
│
├── frontend/
│   ├── src/
│   │   ├── admin/                 # Dedicated Admin Management Module
│   │   │   ├── components/        # Admin Sidebar, Header, Modal overlays
│   │   │   ├── pages/             # Dashboard, Verifications, Confessions, Users, Chats
│   │   │   └── services/api.ts    # Admin API client
│   │   ├── components/            # Student UI components (BottomNav, Header, Modals)
│   │   ├── pages/
│   │   │   ├── Activity.tsx       # Incoming/Outgoing interaction requests
│   │   │   ├── Chat.tsx           # 1-on-1 real-time messaging interface
│   │   │   ├── CreateConfession.tsx # Story composer
│   │   │   ├── Feed.tsx           # Live campus story feed & top search bar
│   │   │   ├── Profile.tsx        # Student profile, stats, meme cat avatar & interests
│   │   │   ├── SetupStep1.tsx     # Mystery name & gender selection
│   │   │   ├── SetupStep2.tsx     # Academic info, email OTP verification & 5 interests
│   │   │   └── SetupStep3.tsx     # Student photo ID card scanner
│   │   ├── services/
│   │   │   └── apiClient.ts       # Unified REST & WebSocket connection service
│   │   ├── store/
│   │   │   └── AppContext.tsx     # Global React Context store & state reducers
│   │   ├── utils/
│   │   │   └── memeCats.ts        # 18 Genuine Campus Interests & Meme Cat GIF library
│   │   ├── App.tsx                # Client route tree
│   │   └── main.tsx               # React DOM bootstrap
│   ├── package.json
│   └── vite.config.ts
└── README.md
```

---

## 🗄️ Database Schema

The Prisma database schema contains 14 connected models:

| Model | Description |
| :--- | :--- |
| **`User`** | Stores anonymous name, real name, email, password hash, college, semester, branch, and badge status. |
| **`Confession`** | Stories with likes count, college tag, approval state, and visibility rules (*public / tagged*). |
| **`ConfessionLike`** | Compound-unique likes ensuring one like per user per confession. |
| **`ConfessionComment`** | Threaded responses on stories. |
| **`InteractionRequest`** | Connection handshake (`Pending` ➔ `Accepted` / `Declined`). |
| **`ChatRoom`** | 1-on-1 private messaging channel provisioned upon request acceptance. |
| **`ChatMessage`** | Text & media messages sent between matched students. |
| **`StudentVerification`**| Stores captured student ID cards for staff approval. |
| **`Notification`** | In-app alerts for likes, accepted requests, and notices. |
| **`Report`** | User & content moderation reports with audit details. |
| **`Payment`** | Transaction logging for campus events/features. |
| **`StaffAdmin`** | Admin panel staff roles and permission arrays. |
| **`AuditLog`** | Security trail of all administrative actions. |
| **`SystemSetting`** | Dynamic global configuration keys and toggles. |

---

## 📡 API Reference

### 🔐 Authentication & Verification
- `POST /api/auth/register`: Register student account.
- `POST /api/auth/login`: Student login.
- `POST /api/auth/send-email-verification`: Dispatch 6-digit OTP to student email.
- `POST /api/auth/verify-email-otp`: Verify 6-digit OTP code (15m TTL).
- `GET /api/auth/me`: Fetch authenticated user session.

### 📝 Stories & Feed
- `GET /api/confession/feed`: Get filtered campus feed (*supports college, branch, search*).
- `POST /api/confession`: Create a new public or tagged confession.
- `POST /api/confession/:id/like`: Toggle like on a story.
- `GET /api/confession/my`: Get stories authored by logged-in user.
- `GET /api/confession/users/search`: Search students by real name or mystery name.

### 🤝 Connections & Chat
- `GET /api/interaction/my`: Fetch incoming and outgoing connection requests.
- `POST /api/interaction/respond`: Send connection request on a story.
- `POST /api/interaction/confessor-action`: Author accepts or declines request (*triggers real-time room creation*).
- `GET /api/chatroom/:id/messages`: Retrieve chat message history.
- `POST /api/chatroom/message`: Send message into chat room.

### 👑 Admin Console
- `POST /api/admin/auth/login`: Admin login.
- `GET /api/admin/stats`: Overview counts of users, stories, verifications, and reports.
- `GET /api/admin/verifications`: List captured student ID cards for badge review.
- `PATCH /api/admin/verifications/:id`: Approve or reject verification.
- `GET /api/admin/confessions`: List all confessions for moderation.
- `PATCH /api/admin/confessions/:id/moderate`: Hide, flag, or approve story.
- `GET /api/admin/users`: List registered students with suspend/ban actions.

---

## ⚡ Real-Time WebSocket Engine

The real-time layer operates over WebSockets with SignalR protocol fallback:
- **WebSocket Endpoint**: `ws://localhost:5000/hubs/chat`
- **Negotiate URL**: `http://localhost:5000/hubs/chat/negotiate`

### Active Events:
| Event Name | Direction | Description |
| :--- | :--- | :--- |
| `SendMessage` | Client ➔ Server | Send text message into chat room |
| `ReceiveMessage` | Server ➔ Client | Broadcast new message to room participants |
| `InteractionOutcomeReceived` | Server ➔ Client | Notify requester that author accepted/declined |
| `UserTyping` | Bidirectional | Real-time typing indicators |

---

## 🚀 Getting Started & Installation

### Prerequisites
- **Node.js**: v18.0.0 or higher
- **npm**: v9.0.0 or higher

---

### Step 1: Clone & Setup Backend

```bash
# Navigate to backend directory
cd C:\Himanshu\backend

# Install dependencies
npm install

# Build TypeScript
npm run build

# Start the Backend Server
npm run start
```
*Backend runs on: **`http://localhost:5000`***

---

### Step 2: Setup Frontend

```bash
# Open a new terminal and navigate to frontend
cd C:\Himanshu\frontend

# Install dependencies
npm install

# Start Vite Development Server
npm run dev
```
*Frontend runs on: **`http://localhost:5174`*** *(or `http://localhost:5173`)*

---

### Step 3: (Optional) Connect Live PostgreSQL Database

1. Provision a PostgreSQL database (for example, via a managed Postgres provider).
2. Copy your PostgreSQL Connection URI from your database provider dashboard.
3. Copy `backend/.env.example` to `backend/.env` and set `DATABASE_URL`:
   ```env
   DATABASE_URL="postgresql://USER:PASSWORD@HOST:PORT/DATABASE?sslmode=require"
   ```
4. Push database migrations:
   ```bash
   cd C:\Himanshu\backend
   npx prisma db push
   ```

---

## ⚙️ Environment Configuration

### `backend/.env` (see `backend/.env.example`)
```env
PORT=5000
JWT_SECRET=<your-jwt-secret-min-32-chars>
DATABASE_URL="postgresql://USER:PASSWORD@HOST:PORT/DATABASE?sslmode=require"
ADMIN_SEED_EMAIL=admin@example.com
ADMIN_SEED_PASSWORD=<your-strong-admin-password-min-12-chars>
TRUST_PROXY_HOPS=1
FRONTEND_ORIGINS=https://your-app.vercel.app
TURNSTILE_SECRET_KEY=<your-cloudflare-turnstile-secret-key>
# Temporary only: disable (false) immediately after verifying TRUST_PROXY_HOPS
ENABLE_DEBUG_ENDPOINTS=false
BREVO_API_KEY=<your-brevo-api-key>
MAILJET_API_KEY=<optional-mailjet-api-key>
MAILJET_API_SECRET=<optional-mailjet-api-secret>
EMAIL_FROM=no-reply@example.com
EMAIL_FROM_NAME=Finding
# Private S3-compatible bucket (Backblaze B2) for student ID photos (required in production)
S3_ENDPOINT=https://s3.us-west-004.backblazeb2.com
S3_REGION=us-west-004
S3_BUCKET=your-private-id-photos-bucket
S3_ACCESS_KEY_ID=<your-b2-key-id>
S3_SECRET_ACCESS_KEY=<your-b2-application-key>
# Days to retain reviewed (Approved or Rejected) ID photos before purge script deletes them
ID_PHOTO_RETENTION_DAYS=7
```

> **Note:** `ENABLE_DEBUG_ENDPOINTS=true` temporarily enables the admin-only `GET /api/admin/debug/client-ip` endpoint to verify `TRUST_PROXY_HOPS` on Render. Set `ENABLE_DEBUG_ENDPOINTS=false` immediately after verification.
> **Retention:** Schedule `npx tsx scripts/purge-expired-id-photos.ts --apply` daily (or run manually after dry-run) to delete reviewed ID photos older than `ID_PHOTO_RETENTION_DAYS`.

---

## 👑 Admin Panel Guide

1. Navigate to: [http://localhost:5174/admin/login](http://localhost:5174/admin/login)
2. Sign in with the admin credentials configured in your database (initially seeded from `ADMIN_SEED_EMAIL` and `ADMIN_SEED_PASSWORD` in `backend/.env`).
3. Features available inside the console:
   - **Dashboard**: Live system health, post statistics, active user analytics.
   - **ID Verification**: Inspect student ID photos taken during onboarding and click **Approve** to issue blue verification checkmarks.
   - **Content Moderator**: Delete or hide spam stories.
   - **User Registry**: Ban, unban, or inspect student profile records.

---

## 📄 License

This project is built for campus community communication and student networking. All rights reserved.
