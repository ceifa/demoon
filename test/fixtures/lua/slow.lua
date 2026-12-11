-- Awaits while loading, so that two tasks can ask for it at the same time.
slow_loads = (slow_loads or 0) + 1
demoon.sleep(20):await()
return { loads = slow_loads }
