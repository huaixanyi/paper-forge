"""Source edge adjacency, independent of the paper unfolding engine."""
import numpy as np


def edge_map(faces):
    result = {}
    for face_id, face in enumerate(faces):
        for a, b in zip(face, np.roll(face, -1)):
            result.setdefault(tuple(sorted((int(a), int(b)))), []).append(face_id)
    return result
