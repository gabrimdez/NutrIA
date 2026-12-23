from datetime import timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.services.auth_service import REFRESH_REPLAY_WINDOW, AuthService, _hash_refresh_token


class FakeAuthRepo:
    def __init__(self, stored, user):
        self.stored = stored
        self.user = user
        self.revoked = False

    async def get_refresh_token(self, token_hash):
        return self.stored if self.stored.token_hash == token_hash else None

    async def get_by_id(self, user_id):
        return self.user if str(self.user.id) == str(user_id) else None

    async def revoke_refresh_token(self, token_hash, revoked_at, replaced_by_hash=None):
        self.revoked = True


@pytest.mark.asyncio
async def test_refresh_rejects_token_from_previous_token_version():
    raw_token = "refresh-token-value"
    user_id = uuid4()
    stored = SimpleNamespace(
        user_id=user_id,
        token_hash=_hash_refresh_token(raw_token),
        token_version=1,
        expires_at=None,
        revoked_at=None,
    )
    user = SimpleNamespace(id=user_id, token_version=2, email="user@example.com")
    service = AuthService(db=object())
    fake_repo = FakeAuthRepo(stored, user)
    service.auth_repo = fake_repo

    with pytest.raises(HTTPException) as exc:
        await service.refresh_session(raw_token)

    assert exc.value.status_code == 401
    assert fake_repo.revoked is True


class FakeRotatingRepo:
    """Guarda los tokens en memoria con la misma semántica que AuthRepository."""

    def __init__(self, user):
        self.user = user
        self.tokens = {}

    async def create_refresh_token(self, *, user_id, token_hash, token_version, expires_at):
        self.tokens[token_hash] = SimpleNamespace(
            user_id=user_id,
            token_hash=token_hash,
            token_version=token_version,
            expires_at=expires_at,
            revoked_at=None,
            replaced_by_hash=None,
        )

    async def get_refresh_token(self, token_hash):
        return self.tokens.get(token_hash)

    async def get_by_id(self, user_id):
        return self.user if str(self.user.id) == str(user_id) else None

    async def revoke_refresh_token(self, token_hash, revoked_at, replaced_by_hash=None):
        token = self.tokens.get(token_hash)
        if token and token.revoked_at is None:
            token.revoked_at = revoked_at
            token.replaced_by_hash = replaced_by_hash

    async def relink_rotated_refresh_token(self, token_hash, replaced_by_hash):
        self.tokens[token_hash].replaced_by_hash = replaced_by_hash


@pytest.fixture
async def rotating(monkeypatch):
    monkeypatch.setattr("app.services.auth_service._jwt_secret", lambda: "clave-solo-para-pruebas-de-32-caracteres")
    user = SimpleNamespace(id=uuid4(), token_version=0, email="user@example.com")
    service = AuthService(db=object())
    service.auth_repo = FakeRotatingRepo(user)
    login = await service._issue_session(user, remember_me=True)
    return service, login.refresh_token


async def _assert_rejected(service, token):
    with pytest.raises(HTTPException) as exc:
        await service.refresh_session(token)
    assert exc.value.status_code == 401


async def test_refresh_survives_lost_responses(rotating):
    service, original = rotating
    await service.refresh_session(original)  # la respuesta no llega al móvil
    await service.refresh_session(original)  # y la siguiente tampoco
    received = await service.refresh_session(original)

    assert (await service.refresh_session(received.refresh_token)).access_token


async def test_replaying_revokes_the_successor_that_was_lost(rotating):
    service, original = rotating
    lost = await service.refresh_session(original)
    received = await service.refresh_session(original)
    await service.refresh_session(received.refresh_token)

    await _assert_rejected(service, lost.refresh_token)


async def test_old_token_is_rejected_once_its_successor_was_used(rotating):
    service, original = rotating
    received = await service.refresh_session(original)
    await service.refresh_session(received.refresh_token)

    await _assert_rejected(service, original)


async def test_old_token_is_rejected_after_logout(rotating):
    service, original = rotating
    received = await service.refresh_session(original)
    await service.revoke_refresh_token(received.refresh_token)

    await _assert_rejected(service, original)


async def test_old_token_is_rejected_after_the_replay_window(rotating):
    service, original = rotating
    await service.refresh_session(original)
    service.auth_repo.tokens[_hash_refresh_token(original)].revoked_at -= REFRESH_REPLAY_WINDOW + timedelta(seconds=1)

    await _assert_rejected(service, original)
