"""Borregos Performance · módulo de visión (servicio local).

Runs next to the main app (Rust .exe or Node server), which installs it, starts it on 127.0.0.1 and proxies
/api/vision/* to it. Everything it stores lives under one data directory:

    models/     stack/ (the volleyball_analytics models: balon, jugadores, cancha, estado, acciones; see stack.py),
                respaldos/ (the models and training data from before the stack, moved there untouched)
    acciones/   your hand-labelled validation set (actions on the videos you reserve for validation)
    componentes/ optional Python components (transformers, dill): what each install added and how to undo it
"""

VERSION = "2.0.0"

#: Object classes of the analysis results (the stack's ball model gives the ball, its pose model the players).
CLASSES = ("ball", "player", "net")
CLASS_LABELS = {"ball": "Balón", "player": "Jugador", "net": "Red"}

#: Action classes of the chain (volleyball_analytics' «receive» is our «defense»: reception or dig, by the sequence).
ACTION_CLASSES = ("block", "defense", "serve", "set", "spike")
ACTION_LABELS = {"block": "Bloqueo", "defense": "Defensa / recepción", "serve": "Saque", "set": "Colocación", "spike": "Ataque"}
