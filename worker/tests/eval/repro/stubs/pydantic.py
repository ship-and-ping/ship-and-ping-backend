"""필수 칸 검사만 하는 BaseModel 대역. 빠진 필수 칸은 TypeError로 알린다."""


class BaseModel:
    def __init__(self, **values):
        for name in type(self).__annotations__:
            if name not in values and not hasattr(type(self), name):
                raise TypeError("field required: " + name)
            setattr(self, name, values.get(name, getattr(type(self), name, None)))

    def model_dump(self):
        return {name: getattr(self, name) for name in type(self).__annotations__}
