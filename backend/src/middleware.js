'use strict';
const { verifyToken } = require('./auth');

// Consistent JSON error shape: { error: { code, message } }
function fail(reply, status, code, message) {
  return reply.code(status).send({ error: { code, message } });
}

// preHandler: require a valid Bearer token. Sets request.user.
async function requireAuth(request, reply) {
  const header = request.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return fail(reply, 401, 'UNAUTHORIZED', 'Login required');
  try {
    request.user = verifyToken(token);
  } catch {
    return fail(reply, 401, 'UNAUTHORIZED', 'Session expired, please login again');
  }
}

// preHandler factory: require one of the given roles.
function requireRole(...roles) {
  return async (request, reply) => {
    if (!roles.includes(request.user.role)) {
      return fail(reply, 403, 'FORBIDDEN', 'Permission required — ask Admin');
    }
  };
}

/**
 * Resolve which branch a request may touch.
 * Admin: ?branch_id / body.branch_id if given, else null = all branches.
 * Manager/staff: always their own branch; asking for another branch is rejected.
 * Returns { branchId } or { error: [status, code, message] }.
 */
function resolveBranch(request, requested) {
  const user = request.user;
  if (user.role === 'admin') {
    return { branchId: requested ? Number(requested) : null };
  }
  if (requested && Number(requested) !== Number(user.branch_id)) {
    return { error: [403, 'FORBIDDEN', 'You can only access your own branch'] };
  }
  return { branchId: Number(user.branch_id) };
}

module.exports = { fail, requireAuth, requireRole, resolveBranch };
