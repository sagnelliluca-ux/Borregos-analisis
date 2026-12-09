"""Action recognition (see docs/VISION.md, «Acciones»).

    engines.py     the action model: volleyball_analytics' detector (stack «acciones», see stack.py)
    examples.py    the actions you label by hand on your validation videos (the metric that counts)
    contacts.py    ball-contact candidates from the ball trajectory of a stored analysis
    detector.py    action detector over the video, boxes tied to player tracks, per-track voting
    chain.py       <video>.vision/chain.json: candidates with the evidence of each engine, the user's reviews
    job.py         the «acciones» job that runs the chosen engine on a video
    validation.py  the evaluation on the hand-labelled frames of your validation videos (the metric that counts)
    api.py         HTTP routes
"""
