'use strict';
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const SECRET = process.env.JWT_SECRET || 'dev-only-change-me';
const EXPIRES = process.env.JWT_EXPIRES_IN || '12h';

function signToken(user) {
  return jwt.sign(
    { sub: user.id, username: user.username, role: user.role, branch_id: user.branch_id },
    SECRET,
    { expiresIn: EXPIRES }
  );
}

function verifyToken(token) {
  return jwt.verify(token, SECRET);
}

const hashPassword = (plain) => bcrypt.hash(plain, 10);
const checkPassword = (plain, hash) => bcrypt.compare(plain, hash);

module.exports = { signToken, verifyToken, hashPassword, checkPassword };
