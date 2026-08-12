"""
Builds the embedding model Saaf Safai will ship, and verifies every claim
about it rather than trusting documentation.

A stock MobileNetV3 ONNX export only outputs 1000-class logits. We need the
penultimate feature vector, which is NOT a graph output by default — so the
model is exported with an explicit embedding head instead of trying to patch
an intermediate tensor out of someone else's graph.
"""
import os, json, numpy as np, torch, torch.nn as nn, torchvision, onnx, onnxruntime as ort
from onnxruntime.quantization import quantize_dynamic, QuantType

OUT = os.path.dirname(os.path.abspath(__file__))
FP32 = os.path.join(OUT, "mobilenetv3s_embed_fp32.onnx")
INT8 = os.path.join(OUT, "mobilenetv3s_embed_int8.onnx")


class EmbedNet(nn.Module):
    """MobileNetV3-Small truncated to its feature representation.

    torchvision's classifier is Linear(576->1024) -> Hardswish -> Dropout ->
    Linear(1024->1000). We keep through the Hardswish: that 1024-d vector is
    the richest representation before the model collapses to ImageNet
    classes, and ImageNet classes are useless for "are these the same photo".
    L2 normalisation is folded into the graph so cosine similarity on device
    is a plain dot product.
    """
    def __init__(self):
        super().__init__()
        m = torchvision.models.mobilenet_v3_small(
            weights=torchvision.models.MobileNet_V3_Small_Weights.IMAGENET1K_V1
        )
        self.features = m.features
        self.avgpool = m.avgpool
        self.head = nn.Sequential(m.classifier[0], m.classifier[1])  # Linear + Hardswish

    def forward(self, x):
        x = self.features(x)
        x = self.avgpool(x)
        x = torch.flatten(x, 1)
        x = self.head(x)
        return x / x.norm(p=2, dim=1, keepdim=True).clamp_min(1e-12)


def main():
    net = EmbedNet().eval()
    dummy = torch.randn(1, 3, 224, 224)

    torch.onnx.export(
        net, dummy, FP32,
        input_names=["input"], output_names=["embedding"],
        # Fixed batch of 1 and the legacy exporter: on-device we infer one
        # image at a time, and the dynamo path emitted a graph whose shape
        # annotations (576 vs 1024) broke ONNX shape inference during
        # quantization. A static shape is also what lets ORT plan buffers
        # once instead of per call.
        opset_version=13,
        dynamo=False,
    )

    # Dynamic INT8: weights quantized, activations computed at runtime. Chosen
    # over static because static needs a calibration dataset of real photos,
    # which we cannot ship, and dynamic needs none while still giving the
    # size/speed win on CPU.
    quantize_dynamic(FP32, INT8, weight_type=QuantType.QUInt8)

    report = {}
    for label, path in (("fp32", FP32), ("int8", INT8)):
        m = onnx.load(path)
        onnx.checker.check_model(m)
        sess = ort.InferenceSession(path, providers=["CPUExecutionProvider"])
        i, o = sess.get_inputs()[0], sess.get_outputs()[0]
        out = sess.run(None, {i.name: dummy.numpy()})[0]
        report[label] = {
            "size_mb": round(os.path.getsize(path) / 1e6, 2),
            "input_name": i.name, "input_shape": i.shape, "input_type": i.type,
            "output_name": o.name, "output_shape": o.shape,
            "embedding_dim": int(out.shape[1]),
            "l2_norm": round(float(np.linalg.norm(out[0])), 6),
            "opset": m.opset_import[0].version,
        }

    # Does INT8 preserve similarity ranking? That is the only property we
    # actually depend on — absolute embedding values are irrelevant.
    f = ort.InferenceSession(FP32, providers=["CPUExecutionProvider"])
    q = ort.InferenceSession(INT8, providers=["CPUExecutionProvider"])
    torch.manual_seed(0)
    base = torch.randn(1, 3, 224, 224)
    variants = {
        "identical": base.clone(),
        "slight_noise": base + torch.randn_like(base) * 0.02,
        "brightness": base * 1.15,
        "unrelated": torch.randn(1, 3, 224, 224),
    }
    bf = f.run(None, {"input": base.numpy()})[0][0]
    bq = q.run(None, {"input": base.numpy()})[0][0]
    sims = {}
    for name, v in variants.items():
        vf = f.run(None, {"input": v.numpy()})[0][0]
        vq = q.run(None, {"input": v.numpy()})[0][0]
        sims[name] = {"fp32_cos": round(float(bf @ vf), 4), "int8_cos": round(float(bq @ vq), 4)}

    print(json.dumps({"models": report, "similarity_check": sims}, indent=2))


if __name__ == "__main__":
    main()
