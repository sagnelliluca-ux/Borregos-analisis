"""Detection pipeline shared by the Videoteca analysis and the live mode (one implementation of each piece).

    runtime      the active model version, loaded once and kept in memory (FP16 on CUDA)
    ball         Kalman filter + ROI search around the predicted position; offline gap interpolation
    players      ByteTrack (Ultralytics) over the player detections
    calibration  court homography (4 corners + net), per video and as reusable camera profiles
    results      <id>.vision/ folder: analysis.json + detections.sqlite
    analyze      analysis job for a stored video
    bench        «Medir rendimiento»: time of every stage on this machine
"""
