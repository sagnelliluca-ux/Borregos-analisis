"""Action recognition (see docs/VISION.md, «Acciones»).

    engines.py     the engines that can name an action: VolleyVision's original detector (downloaded), the action
                   versions you train, and the pose model used by the pose-prototype engine
    examples.py    action examples you label on your own videos: pose prototypes + the validation set
    split.py       grouped train/val split of imported datasets (by origin, else by image similarity; never at random)
    contacts.py    ball-contact candidates from the ball trajectory of a stored analysis
    pose.py        keypoints, their normalisation and the nearest-prototype classifier
    detector.py    action detector over the video, boxes tied to player tracks, per-track voting
    chain.py       <video>.vision/chain.json: candidates with the evidence of each engine, the user's reviews
    job.py         the «acciones» job that runs the chosen engine on a video
    validation.py  the evaluation on the hand-labelled frames of your validation videos (the metric that counts)
    api.py         HTTP routes
"""
