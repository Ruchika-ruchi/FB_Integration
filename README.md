cd C:\Projects\PQC_Direct_Connect

@'
# Product Quality Check (PQC) — Direct Frontend-Backend Integration

Direct point-to-point integration between the React + TypeScript frontend (`PQC_FRONTEND`) and the FastAPI inspection backend (`pqc-backend`), replacing the earlier adapter/mock provider layer.

## Architecture Overview
- **Frontend (`PQC_FRONTEND`):** React, TypeScript, Vite (`http://localhost:3000`)
- **Backend (`pqc-backend`):** FastAPI, SQLite, OpenCV, OpenCascade (`cadquery-ocp`) (`http://127.0.0.1:8000`)
- **Direct API Wiring (`src/utils/apiHelpers.ts`):**
  - `POST /api/v1/inspections` — Submits part photos and optional `.STEP` CAD files (`profile=drawing` or `profile=auto`)
  - `GET /api/v1/inspections` — Loads inspection history summaries (including failed runs)
  - `GET /api/v1/inspections/{id}/measurements`, `/files`, `/report` — Lazy-loads detailed measurements, annotated images, warnings, and downloadable reports for the selected inspection

## Key Integration Improvements
- Removed `src/data` adapter/mock layer for direct end-to-end communication
- Unified feature mapping (`buildFeaturesFromPayload`) across Results and History views
- Validated `.STEP` file headers (`ISO-10303-21`) prior to submission
- Mapped backend warnings, notes, holes, and notches into the results view
- Added HTTP status/content-type validation (`parseApiResponse`), request timeout handling, and duplicate-submit protection

## Quick Start

### 1. Start the Backend

```powershell
cd pqc-backend
.\venv\Scripts\Activate.ps1
python -m uvicorn backend.partvision_backend.main:app --host 127.0.0.1 --port 8000

2. Start the Frontend
PowerShell
cd PQC_FRONTEND
npm install
npm run dev

