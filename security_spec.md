# CBBOSS AI Firestore Security Specification

## 1. Data Invariants
1. **Exclusive Super Admin**: Only `request.auth.token.email == 'omermikayilov69@gmail.com'` with `request.auth.token.email_verified == true` holds `role == 'super_admin'`.
2. **No Self-Privilege Escalation**: Regular users must create their `/users/{userId}` document with `role == 'user'` and `banned == false` and may never modify `role` or `banned`.
3. **PII Isolation**: User email records in `/users/{userId}` can only be read by the document owner or a verified Admin/Super Admin; regular users cannot list `/users`.
4. **Private Chat Ownership**: Conversations and their nested `/messages/{messageId}` subcollection documents are strictly readable and writable only by `ownerId == request.auth.uid`, validated against the parent conversation document.
5. **Suspended Accounts Blocked**: Users with `banned == true` cannot create conversations, append messages, read system config, or log new AI requests.
6. **Admin Config Protection**: Only the Super Admin (`omermikayilov69@gmail.com`) can create or update `/systemConfig/global`.

## 2. Adversarial "Dirty Dozen" Payloads (All Must Fail with PERMISSION_DENIED)
1. **Self-Admin Registration**: Non-super-admin attempts `create /users/uid1` with `{ role: "admin" }` -> Denied by `(!isSuperAdmin() && incoming().role == 'user')`.
2. **Self-SuperAdmin Registration**: Non-super-admin attempts `create /users/uid1` with `{ role: "super_admin" }` -> Denied by email + role check.
3. **Self-Role Escalation**: Existing user attempts `update /users/uid1` with `{ role: "admin" }` -> Denied by `incoming().role == existing().role` and `affectedKeys().hasOnly(...)`.
4. **Self-Unban**: Suspended user attempts `update /users/uid1` with `{ banned: false }` -> Denied by `incoming().banned == existing().banned`.
5. **Email Spoofing**: Unverified token (`email_verified: false`, `email: "omermikayilov69@gmail.com"`) attempts any read/write -> Denied by `isVerified()`.
6. **Shadow Ghost Field**: User includes `{ isVerified: true }` in `create /users/uid1` -> Denied by `data.keys().hasOnly(...)`.
7. **PII Enumeration**: Regular user runs `list /users` -> Denied (`allow list: if isVerified() && isAdmin()`).
8. **Cross-User Conversation Hijack**: User B updates `/conversations/convA` or creates message with `ownerId: userA` -> Denied by parent `ownerId == request.auth.uid`.
9. **ID Poisoning**: User creates `/conversations/<200-char-id>` -> Denied by `isValidId()`.
10. **Non-Admin System Config Tampering**: Regular user or promoted admin updates `/systemConfig/global` -> Denied (`allow update: if isSuperAdmin()`).
11. **Admin Promoting Self or Modifying Super Admin**: Promoted admin attempts to update `/users/<superAdminUid>` or set `role: "super_admin"` -> Denied by `existing().role == 'user'` & `incoming().role == existing().role`.
12. **Usage Log Tampering**: User tries to `update` or `delete` `/usageLogs/{logId}` or spoof another `userId` -> Denied (`update, delete: if false`; `incoming().userId == request.auth.uid`).
13. **Cross-User Memory Access**: User B attempts `get`, `list`, `create`, `update`, or `delete` on `/users/userA/memories/{memoryId}` or `/userSettings/userA` -> Denied (`isOwner(userId)` + `ownerId == request.auth.uid`).
14. **Memory Content Size / Secret Poisoning**: User submits oversized (`> 500` chars) memory or shadow field -> Denied by `isValidMemory()` (`content.size() <= 500`, `hasOnly(...)`).

