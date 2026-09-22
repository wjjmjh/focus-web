package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"golang.org/x/crypto/bcrypt"
)

func randomToken() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

type credentialsBody struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

func (s *server) newPasswordOK(w http.ResponseWriter, password string) bool {
	if len(password) < 8 {
		s.writeError(w, http.StatusBadRequest, "weak_password", "password must be at least 8 characters")
		return false
	}
	if len(password) > 72 {
		s.writeError(w, http.StatusBadRequest, "password_too_long", "password must be at most 72 bytes")
		return false
	}
	return true
}

// dummyHash keeps login timing uniform for unknown usernames (S04).
var dummyHash, _ = bcrypt.GenerateFromPassword([]byte("focus-timing-equalizer"), bcrypt.DefaultCost)

func (s *server) handleRegister(w http.ResponseWriter, r *http.Request) {
	if env("REGISTRATION", "open") == "closed" {
		s.writeError(w, http.StatusForbidden, "registration_closed",
			"registration is disabled on this server")
		return
	}
	body, ok := s.readCredentials(w, r)
	if !ok {
		return
	}
	if !s.limiter.allow("register:"+clientIP(r), 10, 5*time.Minute) {
		s.writeError(w, http.StatusTooManyRequests, "rate_limited", "too many attempts; try again later")
		return
	}
	if !s.newPasswordOK(w, body.Password) {
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(body.Password), bcrypt.DefaultCost)
	if err != nil {
		s.fail(w, err)
		return
	}
	ctx := r.Context()
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		s.fail(w, err)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var userCount int
	if err := tx.QueryRow(ctx, "SELECT count(*) FROM users").Scan(&userCount); err != nil {
		s.fail(w, err)
		return
	}
	var id string
	err = tx.QueryRow(ctx,
		"INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id",
		body.Username, string(hash)).Scan(&id)
	if err != nil {
		// Only a unique violation means "taken" — anything else is a real
		// failure and must not masquerade as one (A8).
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			s.writeError(w, http.StatusConflict, "username_taken", "username already taken")
			return
		}
		s.fail(w, err)
		return
	}
	// The first account adopts any records from the pre-auth era.
	if userCount == 0 {
		if _, err := tx.Exec(ctx, "UPDATE records SET user_id = $1 WHERE user_id IS NULL", id); err != nil {
			s.fail(w, err)
			return
		}
	}
	token := randomToken()
	if _, err := tx.Exec(ctx,
		"INSERT INTO sessions (token, user_id) VALUES ($1, $2)", token, id); err != nil {
		s.fail(w, err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		s.fail(w, err)
		return
	}
	s.setSessionCookie(w, token)
	s.writeJSON(w, http.StatusOK, map[string]string{"id": id, "username": body.Username})
}

func (s *server) handleLogin(w http.ResponseWriter, r *http.Request) {
	body, ok := s.readCredentials(w, r)
	if !ok {
		return
	}
	if !s.limiter.allow("login:"+clientIP(r)+":"+body.Username, 10, 5*time.Minute) {
		s.writeError(w, http.StatusTooManyRequests, "rate_limited", "too many attempts; try again later")
		return
	}
	var id, hash string
	err := s.pool.QueryRow(r.Context(),
		"SELECT id, password_hash FROM users WHERE username = $1", body.Username).Scan(&id, &hash)
	if err != nil {
		// Unknown user: burn the same bcrypt cost so timing does not
		// disclose which usernames exist (S04).
		_ = bcrypt.CompareHashAndPassword(dummyHash, []byte(body.Password))
		s.writeError(w, http.StatusUnauthorized, "bad_credentials", "wrong username or password")
		return
	}
	if bcrypt.CompareHashAndPassword([]byte(hash), []byte(body.Password)) != nil {
		s.writeError(w, http.StatusUnauthorized, "bad_credentials", "wrong username or password")
		return
	}
	token := randomToken()
	if _, err := s.pool.Exec(r.Context(),
		"INSERT INTO sessions (token, user_id) VALUES ($1, $2)", token, id); err != nil {
		s.fail(w, err)
		return
	}
	s.setSessionCookie(w, token)
	s.writeJSON(w, http.StatusOK, map[string]string{"id": id, "username": body.Username})
}

func (s *server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie("focus_session"); err == nil {
		_, _ = s.pool.Exec(r.Context(), "DELETE FROM sessions WHERE token = $1", c.Value)
	}
	http.SetCookie(w, &http.Cookie{Name: "focus_session", Value: "", Path: "/", MaxAge: -1})
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) handleChangePassword(w http.ResponseWriter, r *http.Request) {
	uid, ok := s.requireUser(w, r)
	if !ok {
		return
	}
	var body struct {
		Current string `json:"current"`
		New     string `json:"new"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&body); err != nil {
		s.writeError(w, http.StatusBadRequest, "invalid_body", "invalid body")
		return
	}
	if !s.limiter.allow("password:"+uid, 10, 5*time.Minute) {
		s.writeError(w, http.StatusTooManyRequests, "rate_limited", "too many attempts; try again later")
		return
	}
	if !s.newPasswordOK(w, body.New) {
		return
	}
	var hash string
	if err := s.pool.QueryRow(r.Context(),
		"SELECT password_hash FROM users WHERE id = $1", uid).Scan(&hash); err != nil {
		s.fail(w, err)
		return
	}
	if bcrypt.CompareHashAndPassword([]byte(hash), []byte(body.Current)) != nil {
		s.writeError(w, http.StatusUnauthorized, "bad_credentials", "current password is wrong")
		return
	}
	newHash, err := bcrypt.GenerateFromPassword([]byte(body.New), bcrypt.DefaultCost)
	if err != nil {
		s.fail(w, err)
		return
	}
	token := ""
	if c, err := r.Cookie("focus_session"); err == nil {
		token = c.Value
	}
	ctx := r.Context()
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		s.fail(w, err)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx,
		"UPDATE users SET password_hash = $2 WHERE id = $1", uid, string(newHash)); err != nil {
		s.fail(w, err)
		return
	}
	// Changing the password revokes every other session (S01 revoke-all).
	if _, err := tx.Exec(ctx,
		"DELETE FROM sessions WHERE user_id = $1 AND token <> $2", uid, token); err != nil {
		s.fail(w, err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		s.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) handleMe(w http.ResponseWriter, r *http.Request) {
	id := s.userID(r)
	if id == "" {
		s.writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "not signed in"})
		return
	}
	var username string
	if err := s.pool.QueryRow(r.Context(),
		"SELECT username FROM users WHERE id = $1", id).Scan(&username); err != nil {
		s.fail(w, err)
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]string{"id": id, "username": username})
}
