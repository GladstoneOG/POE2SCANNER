import threading
import uuid

from poe2_companion.single_instance import SingleInstanceGuard


def test_single_instance_mutex_blocks_duplicate_and_wakes_primary():
    uid = uuid.uuid4().hex
    mutex = f"Local\\PoE2CompanionTestMutex_{uid}"
    event = f"Local\\PoE2CompanionTestEvent_{uid}"

    primary = SingleInstanceGuard(mutex_name=mutex, event_name=event)
    secondary = SingleInstanceGuard(mutex_name=mutex, event_name=event)
    woke = threading.Event()

    try:
        assert primary.acquire() is True
        primary.start_wake_listener(woke.set)

        # Second launch attempt must be rejected and signal the primary instance
        assert secondary.acquire() is False
        assert woke.wait(timeout=2.0), "Expected secondary launch to wake primary instance"
    finally:
        secondary.release()
        primary.release()

    # After release, a new instance can acquire the mutex cleanly
    fresh = SingleInstanceGuard(mutex_name=mutex, event_name=event)
    try:
        assert fresh.acquire() is True
    finally:
        fresh.release()
