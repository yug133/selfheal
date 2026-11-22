# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **One administrator (sysadmin)** on the controller laptop, with the lab VMs running in KVM. Two nodes today;
  the layout must hold for up to about 10 without changing.
- **A university examiner** watching a live demo: a fault is injected and the screen must make it obvious within
  seconds what broke, what the system did, and that it checked its own work.
- **Readers of a printed report**: screenshots of this UI go into an academic report (LaTeX, A4, possibly printed
  in greyscale), so screens must read as static images at about 16 cm wide.

## Product Purpose

Operator dashboard for the Self-Healing Linux Infrastructure Manager (a course project). A FastAPI controller
watches Ubuntu Server VMs through small agents, opens incidents, runs one pre-approved recovery action, verifies
recovery from outside the node, holds some actions for approval, escalates repeated failures to a person, and
writes everything to an audit log. The main screen answers: "Is anything broken right now, and what is the
system doing about it?"

## Positioning

The system checks its own work: recovery is only called recovered after an independent check from the
controller. The dashboard has to make that verification, and the measured times, visible and believable.

## Operating Context

- Live demo with fault injection (`experiments/inject.sh`), observed without reloading the page.
- Experiment scripts parse stored audit values; the dashboard may map them for display but never changes them.
- Lab network may be offline.

## Capabilities and Constraints

- React + TypeScript + Vite in `controller/web/`; `npm run build` type-checks and writes `dist/`, served by the
  controller.
- No CDNs or remote requests at run time; fonts and icons are bundled.
- Dependencies kept few and justified; no UI kit that brings its own look.
- The controller (Python) and the API are not changed by dashboard work.

## Evidence on Hand

- Real API responses captured from a running controller: `controller/web-fixtures/*.json`.
- Mock scenarios for every state: `controller/web/mock/` (`npm run dev:mock`). Anything not captured is marked
  synthetic there.

## Product Principles

1. Clarity and trustworthy numbers over decoration.
2. Every number says what it is measured from; wording never contradicts the measurement.
3. Status is always shape + word, never colour alone (greyscale print, colour-blind viewers).
4. The screen never goes stale silently: data age is always visible when the connection is not live.

## Accessibility & Inclusion

Status readable without colour; keyboard-operable approve/cancel flows; screen-reader text alternatives for
timelines.
